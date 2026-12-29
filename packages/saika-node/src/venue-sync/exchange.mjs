// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { randomBytes, randomUUID } from 'node:crypto';

import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { utcClockTick, utcInstantKey } from '../records/cases/utc-instant.mjs';

import {
  batchCapabilityDigest,
  batchEnabled,
  noticeCapabilityDigest,
  capabilityDigest,
  simulatorCapabilityDigest,
  decodeDelivery,
  encodeFrame,
  streamId,
  windowLimit,
} from './wire.mjs';

const handshakeMs = 30_000;
const retryMs = 2_000;
const sessionMs = 120_000;
const nonce = () => randomBytes(32).toString('base64url');
const validNonce = (s) => /^[A-Za-z0-9_-]{43}$/.test(s) && Buffer.from(s, 'base64url').toString('base64url') === s;
const holds = new Set(['STORE_REGRESSION', 'CONTENT_CONFLICT', 'UNRECOVERABLE_RANGE']);

/**
 * @typedef {object} Session
 * @property {import('./wire.mjs').Body<'hello'>} hello
 * @property {number} deadline
 * @property {import('./wire.mjs').Body<'accept'>} [accept]
 *
 * @typedef {Session & {
 *   proof?: import('./wire.mjs').Body<'proof'>,
 *   lastSent: number,
 *   notified?: string,
 *   sentThrough?: bigint
 * }} Outgoing
 *
 * @typedef {Session & {
 *   challenge: import('./wire.mjs').Body<'challenge'>,
 *   retryAccept?: import('./wire.mjs').Body<'accept'>
 * }} Handshake
 * @typedef {Handshake & {pending?:Handshake}} Incoming
 */

/**
 * @template {import('./wire.mjs').Kind} K
 * @typedef {Extract<import('./wire.mjs').VenueDelivery, {kind: K}>} Delivery
 */

/**
 * @param {import('./wire.mjs').Body<'accept'>} accepted
 * @param {import('./wire.mjs').Body<'record' | 'receipt'>} body
 */
function sameWindow(accepted, body) {
  return (
    body.syncSessionId === accepted.syncSessionId &&
    body.windowId === accepted.windowId &&
    body.sourceStreamId === accepted.sourceStreamId
  );
}

export class VenueExchange {
  /** @param {import('./store.mjs').VenueStore} store */
  constructor(store, publish, now = Date.now) {
    this.store = store;
    this.config = store.config;
    this.publish = publish;
    this.now = now;
    this.livePeers = [...this.config.peers.values()].filter((peer) => peer.send && peer.liveCaseNotices);
    this.latestNotice = null;
    this.batchOnlyPeers = new Set();
    /** @type {Map<string,Outgoing>} */
    this.outgoing = new Map();
    /** @type {Map<string,Incoming>} */
    this.incoming = new Map();
  }

  reset() {
    this.outgoing.clear();
    this.incoming.clear();
  }

  filed() {
    if (!this.livePeers.length) return;
    const self = this.config.self;
    const seq = this.store.highestStoredSeq(self);
    if (!seq || this.latestNotice?.seq === String(seq)) return;
    const event = this.store.event(self, seq);
    this.latestNotice = { seq: String(seq), eventDigest: event.digest, record: JSON.parse(event.record) };
  }

  /** @param {Outgoing} state */
  sendNotice(peer, state) {
    const notice = this.latestNotice;
    const a = state?.accept;
    if (!notice || a?.capabilityDigest !== noticeCapabilityDigest || state.notified === notice.seq) return;
    if (BigInt(notice.seq) < BigInt(a.fromSeq)) return;
    const frame = encodeFrame(this.config, peer, 'notice', {
      type: 'VenueRecord',
      syncSessionId: a.syncSessionId,
      windowId: a.windowId,
      sourceStreamId: a.sourceStreamId,
      ...notice,
    });
    if (this.publish(frame, 'notice')) state.notified = notice.seq;
  }

  disconnect() {
    this.batchOnlyPeers.clear();
    this.latestNotice = null;
    for (const [peer, state] of this.outgoing) {
      if (state.accept || !this.fresh(state.hello.expiresAt)) this.outgoing.delete(peer);
      else state.lastSent = -Infinity;
    }
    for (const [peer, current] of this.incoming) {
      const state = current.pending ?? current;
      if (!this.fresh(state.hello.expiresAt)) this.incoming.delete(peer);
      else {
        // Keep the reply for a live retry. The window opens again only after matching proof.
        this.incoming.set(peer, {
          hello: state.hello,
          challenge: state.challenge,
          deadline: utcClockTick(state.hello.expiresAt),
          retryAccept: state.accept ?? state.retryAccept,
        });
      }
    }
  }

  stream(identity) {
    return streamId(this.config.workspaceId, this.config.meetId, identity.id);
  }

  /**
   * @template {import('./wire.mjs').Kind} K
   * @param {K} kind
   * @param {import('./wire.mjs').Body<K>} body
   */
  send(peer, kind, body) {
    return this.publish(encodeFrame(this.config, peer, kind, body));
  }

  tick() {
    const now = this.now();
    for (const peer of this.config.peers.values()) {
      if (this.incoming.get(peer.id)?.deadline <= now) this.incoming.delete(peer.id);
      if (peer.send && !this.store.held(this.config.self, peer)) this.sendPending(peer, now);
    }
  }

  sendPending(peer, now) {
    const self = this.config.self;
    let state = this.outgoing.get(peer.id);
    if (state?.deadline <= now) {
      this.outgoing.delete(peer.id);
      state = undefined;
    }
    if (!state) {
      const next = this.store.nextSendSequence(self, peer);
      if (!this.store.event(self, next)) {
        if (this.store.highestStoredSeq(self) >= next) this.store.hold(self, peer, 'UNRECOVERABLE_RANGE');
        return;
      }
      /** @type {import('./wire.mjs').Body<'hello'>} */
      const hello = {
        type: 'SyncHello',
        senderId: self.id,
        senderStoreEpoch: self.epoch,
        workspaceId: this.config.workspaceId,
        requestId: randomUUID(),
        nonce: nonce(),
        streamIds: [this.stream(self)],
        fromSeq: String(next),
        capabilityDigest: this.config.simulator
          ? simulatorCapabilityDigest
          : peer.liveCaseNotices && !this.batchOnlyPeers.has(peer.id)
            ? noticeCapabilityDigest
            : peer.batchCaseRegister
              ? batchCapabilityDigest
              : capabilityDigest,
        expiresAt: new Date(now + handshakeMs).toISOString(),
      };
      state = { hello, deadline: now + handshakeMs, lastSent: -Infinity };
      this.outgoing.set(peer.id, state);
    }
    if (peer.liveCaseNotices) this.sendNotice(peer, state);
    if (now - state.lastSent < retryMs) return;
    if (state.accept) this.nextRecord(peer, state);
    else this.sendHandshake(peer, state, now);
  }

  /** @param {Outgoing} state */
  sendHandshake(peer, state, now) {
    const sent = state.proof ? this.send(peer, 'proof', state.proof) : this.send(peer, 'hello', state.hello);
    // A locally busy channel wakes the exchange when its current publication completes.
    state.lastSent = sent ? now : -Infinity;
  }

  /** @param {Outgoing} state */
  nextRecord(peer, state) {
    const self = this.config.self,
      a = state.accept;
    const seq = this.store.nextSendSequence(self, peer);
    if (seq - BigInt(a.fromSeq) >= BigInt(windowLimit)) {
      this.outgoing.delete(peer.id);
      this.sendPending(peer, this.now());
      return;
    }
    const frames = [];
    const count = batchEnabled(a.capabilityDigest) ? windowLimit - Number(seq - BigInt(a.fromSeq)) : 1;
    for (const event of this.store.eventWindow(self, seq, count)) {
      if (event.sequence !== String(seq + BigInt(frames.length))) break;
      frames.push(
        encodeFrame(this.config, peer, 'record', {
          type: 'VenueRecord',
          syncSessionId: a.syncSessionId,
          windowId: a.windowId,
          sourceStreamId: a.sourceStreamId,
          seq: event.sequence,
          eventDigest: event.digest,
          record: JSON.parse(event.record),
        }),
      );
    }
    if (!frames.length) {
      if (this.store.highestStoredSeq(self) >= seq) this.store.hold(self, peer, 'UNRECOVERABLE_RANGE');
      state.lastSent = -Infinity;
      return;
    }
    const delivery =
      frames.length === 1
        ? frames[0]
        : {
            channel: frames[0].channel,
            bytes: Buffer.from(JSON.stringify(frames.map(({ bytes }) => Buffer.from(bytes).toString('base64')))),
          };
    if (this.publish(delivery, peer.liveCaseNotices ? 'record' : undefined)) {
      state.lastSent = this.now();
      state.sentThrough = seq + BigInt(frames.length - 1);
    } else state.lastSent = -Infinity;
  }

  fresh(expiresAt) {
    const remaining = utcClockTick(expiresAt) - this.now();
    return remaining > 0 && remaining <= handshakeMs;
  }

  /**
   * @template {Session} T
   * @param {T | undefined} state
   * @returns {T | null}
   */
  active(state) {
    return state?.deadline > this.now() ? state : null;
  }

  receive(channel, bytes, packet) {
    // Retain-as-published subscriptions expose the original retain flag on live delivery as well.
    if (packet.retain || packet.qos !== 1) throw new Error('Invalid venue MQTT delivery');
    const delivery = decodeDelivery(this.config, channel, bytes);
    const { kind, body, peer } = delivery;
    const self = this.config.self;
    const inbound = ['hello', 'proof', 'record', 'notice'].includes(kind);
    if (inbound ? !peer.receive : !peer.send) return;
    const hold = inbound ? this.store.holdReason(peer, self) : this.store.holdReason(self, peer);
    if (hold) {
      if (kind === 'hello' || kind === 'proof') this.reject(peer, body.requestId, hold);
      return;
    }
    switch (kind) {
      case 'hello':
        return this.hello(peer, this.active(this.incoming.get(peer.id)), body);
      case 'proof':
        return this.proof(peer, this.active(this.incoming.get(peer.id)), body);
      case 'notice':
        return this.#receiveNotice(delivery);
      case 'record':
        return this.#receiveRecords(delivery);
      case 'challenge':
        return this.#receiveChallenge(delivery);
      case 'accept':
        return this.#receiveAccept(delivery, self);
      case 'receipt':
        return this.receipt(peer, this.active(this.outgoing.get(peer.id)), body, bytes);
      case 'reject':
        return this.#receiveReject(delivery, self);
    }
  }

  /** @param {Delivery<'notice'>} delivery */
  #receiveNotice({ peer, body, bytes }) {
    const accepted = this.active(this.incoming.get(peer.id))?.accept;
    if (
      !peer.liveCaseNotices ||
      accepted?.capabilityDigest !== noticeCapabilityDigest ||
      !sameWindow(accepted, body) ||
      BigInt(body.seq) < BigInt(accepted.fromSeq)
    )
      return;
    this.store.notice(peer, body, bytes);
  }

  /** @param {Delivery<'record'>} delivery */
  #receiveRecords({ peer, body, bytes, records }) {
    const current = this.active(this.incoming.get(peer.id));
    const accepted = current?.accept;
    const delivery = records ?? [{ body, bytes }];
    if (
      !accepted ||
      (records && !batchEnabled(accepted.capabilityDigest)) ||
      !delivery.every(({ body: record }) => sameWindow(accepted, record))
    )
      return;
    try {
      this.send(peer, 'receipt', this.store.receive(peer, accepted, delivery));
    } catch (error) {
      if (error.message === 'CONTENT_CONFLICT') this.reject(peer, current.hello.requestId, 'CONTENT_CONFLICT');
      else throw error;
    }
  }

  /**
   * @param {Delivery<'challenge'>} delivery
   */
  #receiveChallenge({ peer, body }) {
    const current = this.active(this.outgoing.get(peer.id));
    if (
      !current ||
      current.accept ||
      body.requestId !== current.hello.requestId ||
      body.receiverId !== peer.id ||
      body.receiverStoreEpoch !== peer.epoch ||
      !validNonce(body.nonce) ||
      !this.fresh(body.expiresAt) ||
      utcInstantKey(body.expiresAt) > utcInstantKey(current.hello.expiresAt) ||
      body.helloDigest !== digest(current.hello)
    )
      return;
    const transcriptDigest = digest({ hello: current.hello, challenge: body });
    if (current.proof && current.proof.transcriptDigest !== transcriptDigest) return;
    // The receiver may choose a shorter lifetime than the sender requested.
    current.deadline = utcClockTick(body.expiresAt);
    current.proof = { type: 'SyncProof', requestId: body.requestId, transcriptDigest };
    this.sendHandshake(peer, current, this.now());
  }

  /**
   * @param {Delivery<'accept'>} delivery
   * @param {import('./venue-config.mjs').VenueIdentity} self
   */
  #receiveAccept({ peer, body }, self) {
    const current = this.active(this.outgoing.get(peer.id));
    if (
      !current?.proof ||
      current.accept ||
      body.requestId !== current.hello.requestId ||
      body.transcriptDigest !== current.proof.transcriptDigest ||
      body.receiverStoreEpoch !== peer.epoch ||
      body.fromSeq !== current.hello.fromSeq ||
      body.capabilityDigest !== current.hello.capabilityDigest ||
      body.sourceStreamId !== this.stream(self)
    )
      return;
    current.accept = body;
    current.deadline = this.now() + sessionMs;
    this.nextRecord(peer, current);
  }

  /**
   * @param {Delivery<'reject'>} delivery
   * @param {import('./venue-config.mjs').VenueIdentity} self
   */
  #receiveReject({ peer, body }, self) {
    const current = this.active(this.outgoing.get(peer.id));
    if (
      current &&
      !current.accept &&
      body.requestId === current.hello.requestId &&
      body.code === 'CAPABILITY_MISMATCH' &&
      current.hello.capabilityDigest === noticeCapabilityDigest
    ) {
      this.batchOnlyPeers.add(peer.id);
      this.outgoing.delete(peer.id);
      this.sendPending(peer, this.now());
      return;
    }
    if (current && body.requestId === current.hello.requestId && holds.has(body.code))
      this.store.hold(self, peer, body.code);
  }

  reject(peer, requestId, code) {
    this.send(peer, 'reject', { type: 'SyncReject', requestId, code, reason: code });
  }

  /**
   * @param {Incoming | null} current
   * @param {import('./wire.mjs').Body<'hello'>} body
   */
  hello(peer, current, body) {
    const self = this.config.self;
    if (
      body.senderId !== peer.id ||
      body.senderStoreEpoch !== peer.epoch ||
      body.workspaceId !== this.config.workspaceId ||
      !validNonce(body.nonce) ||
      !this.fresh(body.expiresAt)
    )
      return;
    if (
      (this.config.simulator
        ? body.capabilityDigest !== simulatorCapabilityDigest
        : body.capabilityDigest !== capabilityDigest &&
          !(peer.batchCaseRegister && body.capabilityDigest === batchCapabilityDigest) &&
          !(peer.liveCaseNotices && body.capabilityDigest === noticeCapabilityDigest)) ||
      body.streamIds.length !== 1 ||
      body.streamIds[0] !== this.stream(peer)
    ) {
      this.reject(peer, body.requestId, 'CAPABILITY_MISMATCH');
      return;
    }
    if (current?.pending?.hello.requestId === body.requestId) {
      if (digest(body) === current.pending.challenge.helloDigest)
        this.send(peer, 'challenge', current.pending.challenge);
      return;
    }
    if (current?.hello.requestId === body.requestId) {
      if (digest(body) === current.challenge.helloDigest) this.send(peer, 'challenge', current.challenge);
      return;
    }
    // A new hello can supersede an active session only after fresh proof of control of the sender key.
    /** @type {import('./wire.mjs').Body<'challenge'>} */
    const challenge = {
      type: 'SyncChallenge',
      requestId: body.requestId,
      receiverId: self.id,
      receiverStoreEpoch: self.epoch,
      nonce: nonce(),
      expiresAt: body.expiresAt,
      helloDigest: digest(body),
    };
    const handshake = { hello: body, challenge, deadline: utcClockTick(body.expiresAt) };
    if (current?.accept) current.pending = handshake;
    else this.incoming.set(peer.id, handshake);
    this.send(peer, 'challenge', challenge);
  }

  /**
   * @param {Incoming | null} current
   * @param {import('./wire.mjs').Body<'proof'>} body
   */
  proof(peer, current, body) {
    if (!current) return;
    const state = current.pending?.hello.requestId === body.requestId ? current.pending : current;
    if (
      body.requestId !== state.hello.requestId ||
      body.transcriptDigest !== digest({ hello: state.hello, challenge: state.challenge })
    )
      return;
    if (state.accept) {
      this.send(peer, 'accept', state.accept);
      return;
    }
    if (!this.fresh(state.challenge.expiresAt)) return;
    const self = this.config.self,
      from = BigInt(state.hello.fromSeq);
    if (from > this.store.frontier(peer) + 1n) {
      this.store.hold(peer, self, 'STORE_REGRESSION');
      this.reject(peer, body.requestId, 'STORE_REGRESSION');
      return;
    }
    state.accept = state.retryAccept ?? {
      type: 'SyncAccept',
      requestId: body.requestId,
      syncSessionId: randomUUID(),
      windowId: randomUUID(),
      sourceStreamId: this.stream(peer),
      fromSeq: String(from),
      receiverStoreEpoch: self.epoch,
      capabilityDigest: state.hello.capabilityDigest,
      transcriptDigest: body.transcriptDigest,
    };
    state.deadline = this.now() + sessionMs;
    this.incoming.set(peer.id, state);
    this.send(peer, 'accept', state.accept);
  }

  /**
   * @param {Outgoing | null} state
   * @param {import('./wire.mjs').Body<'receipt'>} body
   */
  receipt(peer, state, body, bytes) {
    const a = state?.accept,
      self = this.config.self;
    if (
      !a ||
      body.workspaceId !== this.config.workspaceId ||
      body.receiverId !== peer.id ||
      body.receiverStoreEpoch !== peer.epoch ||
      !sameWindow(a, body) ||
      body.fromSeq !== a.fromSeq
    )
      return;
    const through = BigInt(body.persistedThrough),
      from = BigInt(a.fromSeq),
      previous = this.store.ack(self, peer);
    const revision = BigInt(body.receiptRevision);
    if (previous && revision < BigInt(previous.receiptRevision)) return;
    if (previous && revision === BigInt(previous.receiptRevision)) {
      if (digest(body) !== digest(previous)) this.store.hold(self, peer, 'CONTENT_CONFLICT');
      return;
    }
    if (previous && through < BigInt(previous.persistedThrough)) {
      this.store.hold(self, peer, 'STORE_REGRESSION');
      return;
    }
    if (
      through < from ||
      state.sentThrough === undefined ||
      through > state.sentThrough ||
      revision !== through ||
      body.checkpointDigest !== this.store.checkpoint(self, peer, from, through)
    ) {
      this.store.hold(self, peer, 'CONTENT_CONFLICT');
      return;
    }
    this.store.saveAck(self, peer, body, bytes);
    this.nextRecord(peer, state);
  }
}
