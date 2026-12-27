// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { X509Certificate, createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { closeSync, constants, fstatSync, openSync, readFileSync, readSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

import { canonicalWireValue as canonical, parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { wireDigest as digest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

import { decodeSignature, encodeSignature, verifySignature } from '../records/evidence/signed-statement.mjs';
import { validateRecord } from '../wire.mjs';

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
/** @typedef {{ [K in Kind]: {peer:any,kind:K,body:Body<K>} }[Kind]} VenueFrame */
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

/**
 * Venue enrollment and witness files use the same restricted JSON profile as the exchange.
 * Check the open file, and take at most one extra byte to detect a concurrent append.
 * @returns {Record<string, any>}
 */
export function readVenueDocument(filename, limit = 256 * 1024) {
  const file = openSync(filename, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(file);
    if (!stat.isFile() || stat.size > limit) throw new SyntaxError('Expected a venue file within the size limit.');
    const buffer = Buffer.alloc(stat.size + 1);
    let length = 0;
    while (length < buffer.length) {
      const count = readSync(file, buffer, length, buffer.length - length, null);
      if (!count) break;
      length += count;
    }
    if (length !== stat.size) throw new SyntaxError('The venue file changed while reading.');
    try {
      const value = parseWireJson(buffer.subarray(0, length), limit);
      if (value && typeof value === 'object' && !Array.isArray(value)) return value;
    } catch {
      // Do not echo any enrollment fields in a startup error or an operator's terminal.
    }
    throw new SyntaxError('Expected a UTF-8 venue JSON object with unique property names.');
  } finally {
    closeSync(file);
  }
}

export function readVenueConfig(filename, { workspaceId, meetId, nodeId }, simulator = false) {
  const base = dirname(resolve(filename));
  const cfg = readVenueDocument(filename);
  if (cfg.workspaceId !== workspaceId || cfg.meetId !== meetId)
    throw new Error('Venue exchange belongs to another workspace or meet');
  const endpoint =
    typeof cfg.broker === 'string' && /^(?:mqtts|wss):\/\/[^\s\p{Cc}\\/@?#]+(\/[^\s\p{Cc}\\?#]*)?$/iu.exec(cfg.broker);
  const invalid = () => new Error('Use a secure MQTT broker origin or a secure WebSocket endpoint');
  if (!endpoint || !URL.canParse(cfg.broker)) throw invalid();
  const url = new URL(cfg.broker);
  if (
    !['mqtts:', 'wss:'].includes(url.protocol) ||
    !url.hostname ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.port === '0' ||
    (endpoint[1] && url.pathname !== endpoint[1]) ||
    (url.protocol === 'mqtts:' && url.pathname && url.pathname !== '/')
  )
    throw invalid();
  const read = (p) => readFileSync(resolve(base, p));
  const identity = (item, publicKey) => {
    validateRecord('Id', item.nodeId);
    validateRecord('Id', item.storeEpoch);
    if (item.previousStoreEpoch !== undefined) validateRecord('Id', item.previousStoreEpoch);
    if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Venue exchange requires an Ed25519 key');
    const keyFingerprint = createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex');
    return {
      id: item.nodeId,
      epoch: item.storeEpoch,
      previousEpoch: item.previousStoreEpoch,
      publicKey,
      keyFingerprint,
    };
  };
  const privateKey = createPrivateKey(read(cfg.signingKeyFile)),
    self = identity(cfg, createPublicKey(privateKey));
  if (!Array.isArray(cfg.peers) || !cfg.peers.length || cfg.peers.length > 128)
    throw new Error('Specify 1 to 128 venue peers');
  if (nodeId !== undefined && nodeId !== self.id) throw new Error('Venue identity differs from the Node identity');
  const tls = { ca: read(cfg.caFile), cert: read(cfg.certificateFile), key: read(cfg.keyFile) };
  const cert = new X509Certificate(tls.cert);
  if (
    cert.ca ||
    cert.subject
      .split('\n')
      .filter((rdn) => rdn.startsWith('CN='))
      .join('') !==
      'CN=' + self.id ||
    !cert.checkPrivateKey(createPrivateKey(tls.key))
  )
    throw new Error('Venue MQTT certificate must identify the configured node');
  const peers = new Map();
  const keys = new Set([self.keyFingerprint]);
  if (simulator && cfg.peers.length !== 1) throw new Error('Register one capture and one personal history receiver.');
  for (const p of cfg.peers) {
    const send = simulator ? p.sendSimulatorSamples : p.sendCaseRegister;
    const receive = simulator ? p.receiveSimulatorSamples : p.receiveCaseRegister;
    if (
      simulator &&
      (send === receive || p.sendCaseRegister || p.receiveCaseRegister || p.batchCaseRegister || p.liveCaseNotices)
    )
      throw new Error('Specify one direction for simulator originals.');
    if (
      (p.workspaceId !== undefined && p.workspaceId !== workspaceId) ||
      (p.meetId !== undefined && p.meetId !== meetId)
    )
      throw new Error('Venue peer belongs to another workspace or meet');
    const peer = identity(p, createPublicKey(read(p.publicKeyFile)));
    if (
      peer.id === self.id ||
      peers.has(peer.id) ||
      keys.has(peer.keyFingerprint) ||
      typeof send !== 'boolean' ||
      typeof receive !== 'boolean' ||
      (p.batchCaseRegister !== undefined && typeof p.batchCaseRegister !== 'boolean') ||
      (p.liveCaseNotices !== undefined && typeof p.liveCaseNotices !== 'boolean') ||
      (p.liveCaseNotices && !p.batchCaseRegister) ||
      !(send || receive)
    )
      throw new Error('Invalid or ambiguous venue peer');
    keys.add(peer.keyFingerprint);
    peers.set(peer.id, {
      ...peer,
      send,
      receive,
      batchCaseRegister: p.batchCaseRegister === true,
      liveCaseNotices: p.liveCaseNotices === true,
    });
  }
  return { workspaceId, meetId, self, peers, privateKey, broker: url.href, tls, simulator };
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
