// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';

import { canonicalWireValue as canonical, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { decodeSignature, encodeSignature, verifySignature } from '../records/evidence/signed-statement.mjs';
import { validateRecord } from '../wire.mjs';

export { readVenueConfig, readVenueDocument } from './venue-config.mjs';

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').VenueSyncEnvelope['kind']} Kind
 * @typedef {import('@sasakiuri/saika-protocol/v3').WireRecords} WireRecords
 */
/** @satisfies {Record<Kind,keyof WireRecords>} */
const bodyTypes = {
  hello: 'SyncHello',
  challenge: 'SyncChallenge',
  proof: 'SyncProof',
  accept: 'SyncAccept',
  record: 'VenueRecord',
  notice: 'VenueRecord',
  receipt: 'Receipt',
  reject: 'SyncReject',
};
/**
 * @template {Kind} K
 * @typedef {WireRecords[typeof bodyTypes[K]]} Body
 */
/** @typedef {{ [K in Kind]: {peer:import('./venue-config.mjs').VenuePeer,kind:K,body:Body<K>} }[Kind]} VenueFrame */
/** @typedef {Extract<VenueFrame,{kind:'record'}> & {bytes:Uint8Array}} RecordFrame */
export const windowLimit = 64;
export const capabilityDigest = digest({ profile: 'saika.venue.case-register.v1', wireMajor: 3, windowLimit });
export const simulatorCapabilityDigest = digest({ profile: 'saika.simulator.originals.v1', wireMajor: 3, windowLimit });
export const batchCapabilityDigest = digest({
  profile: 'saika.venue.case-register.batch.v1',
  wireMajor: 3,
  windowLimit,
});

export const noticeCapabilityDigest = digest({
  profile: 'saika.venue.case-register.batch-notice.v1',
  wireMajor: 3,
  windowLimit,
});
export function batchEnabled(capability) {
  return capability === batchCapabilityDigest || capability === noticeCapabilityDigest;
}

export function streamId(workspaceId, meetId, senderId) {
  const bytes = createHash('sha256')
    .update(canonical({ domain: 'saika.venue.case-register.stream.v1', workspaceId, meetId, senderId }))
    .digest()
    .subarray(0, 16);
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function topic(workspaceId, from, to, kind) {
  return 'saika/v3/' + workspaceId + '/venues/' + to + '/from/' + from + '/' + kind;
}

function signatureBytes(channel, envelope) {
  return canonical({ domain: 'saika.venue.case-register.signature.v1', topic: channel, envelope });
}

/**
 * @template {Kind} K
 * @param {K} kind
 * @param {Body<K>} body
 */
export function encodeFrame(config, peer, kind, body) {
  validateRecord(bodyTypes[kind], body);
  const envelope = {
    schemaVersion: '3.0',
    workspaceId: config.workspaceId,
    meetId: config.meetId,
    senderId: config.self.id,
    senderStoreEpoch: config.self.epoch,
    receiverId: peer.id,
    receiverStoreEpoch: peer.epoch,
    kind,
    body,
  };
  const channel = topic(config.workspaceId, config.self.id, peer.id, kind);
  const signature = encodeSignature(signatureBytes(channel, envelope), config.privateKey, 'base64url');
  return { channel, bytes: canonical({ ...envelope, signature }) };
}

export function decodeFrame(config, channel, bytes) {
  return decodeEnvelope(config, channel, parseWireJson(bytes));
}

/** @returns {VenueFrame} */
function decodeEnvelope(config, channel, frame) {
  const peer = config.peers.get(frame?.senderId);
  if (
    !peer ||
    !Object.hasOwn(bodyTypes, frame.kind) ||
    frame.workspaceId !== config.workspaceId ||
    frame.meetId !== config.meetId ||
    frame.senderStoreEpoch !== peer.epoch ||
    frame.receiverId !== config.self.id ||
    frame.receiverStoreEpoch !== config.self.epoch ||
    channel !== topic(config.workspaceId, peer.id, config.self.id, frame.kind)
  )
    throw new Error('Untrusted venue route');
  validateRecord('VenueSyncEnvelope', frame);
  const { signature, ...envelope } = frame;
  const detached = decodeSignature(signature, 'base64url', 'exact');
  if (!verifySignature(signatureBytes(channel, envelope), peer.publicKey, detached))
    throw new Error('Invalid venue signature');
  const body = validateRecord(bodyTypes[frame.kind], frame.body);
  if (frame.kind === 'record' || frame.kind === 'notice') {
    const simulated = frame.body.record.type === 'SIMULATOR_ORIGINAL';
    if (simulated !== !!config.simulator || (simulated && frame.kind === 'notice'))
      throw new Error('Unexpected record for the registered exchange.');
  }
  // The selected definition validates the body for this exact kind.
  return /** @type {VenueFrame} */ ({ peer, kind: frame.kind, body });
}

/**
 * A case batch contains only individual record frames, including the leading one.
 * @typedef {(RecordFrame & {records?:RecordFrame[]}) |
 * (Exclude<VenueFrame,{kind:'record'}> & {bytes:Uint8Array,records?:never})} VenueDelivery
 */

/** @returns {VenueDelivery} */
export function decodeDelivery(config, channel, bytes) {
  const value = parseWireJson(bytes);
  if (!Array.isArray(value)) return { ...decodeEnvelope(config, channel, value), bytes };
  validateRecord('VenueCaseRegisterBatch', value);
  const readMember = (encoded) => {
    const frame = Buffer.from(encoded, 'base64');
    if (frame.toString('base64') !== encoded) throw new Error('Invalid venue record encoding');
    return { ...decodeFrame(config, channel, frame), bytes: frame };
  };
  const first = readMember(value[0]);
  if (first.kind !== 'record' || !first.peer.batchCaseRegister || !first.peer.receive)
    throw new Error('Invalid venue batch route');
  // Every member verifies against the same directed record topic, which binds both endpoints and the frame kind.
  const records = [first, .../** @type {RecordFrame[]} */ (value.slice(1).map(readMember))];
  return { ...first, records };
}
