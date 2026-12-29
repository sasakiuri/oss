// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { X509Certificate, createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { dirname, resolve } from 'node:path';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readBoundedFile, readKeyMaterial } from '../ledger/local-file.mjs';
import { validateRecord } from '../wire.mjs';

/**
 * Venue enrollment and witness files use the same restricted JSON profile as the exchange.
 * @param {string} filename
 * @returns {Record<string, any>} Only the JSON object shape is known until the consumer checks its fields.
 */
export function readVenueDocument(filename, limit = 256 * 1024) {
  const bytes = readBoundedFile(filename, limit);
  try {
    const value = parseWireJson(bytes, limit);
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {
    // Do not echo any enrollment fields in a startup error or an operator's terminal.
  }
  throw new SyntaxError('Expected a UTF-8 venue JSON object with unique property names.');
}

/**
 * @typedef {ReturnType<typeof readVenueDocument>} Enrollment
 * @typedef {(filename: string) => Buffer} LocalReader
 * @typedef {ReturnType<typeof venueIdentity>} VenueIdentity
 * @typedef {VenueIdentity & {send: boolean, receive: boolean, batchCaseRegister: boolean, liveCaseNotices: boolean}} VenuePeer
 */

/**
 * Allow a WebSocket path, but only the broker origin for native MQTT.
 * @param {unknown} broker
 */
function brokerUrl(broker) {
  const invalid = () => new Error('Use a secure MQTT broker origin or a secure WebSocket endpoint');
  if (typeof broker !== 'string') throw invalid();
  const endpoint = /^(?:mqtts|wss):\/\/[^\s\p{Cc}\\/@?#]+(\/[^\s\p{Cc}\\?#]*)?$/iu.exec(broker);
  if (!endpoint || !URL.canParse(broker)) throw invalid();
  const url = new URL(broker);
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
  return url.href;
}

/**
 * @param {Enrollment} item
 * @param {import('node:crypto').KeyObject} publicKey
 */
function venueIdentity(item, publicKey) {
  const id = validateRecord('Id', item.nodeId);
  const epoch = validateRecord('Id', item.storeEpoch);
  const previousEpoch =
    item.previousStoreEpoch === undefined ? undefined : validateRecord('Id', item.previousStoreEpoch);
  if (publicKey.asymmetricKeyType !== 'ed25519') throw new Error('Venue exchange requires an Ed25519 key');
  const keyFingerprint = createHash('sha256')
    .update(publicKey.export({ type: 'spki', format: 'der' }))
    .digest('hex');
  return {
    id,
    epoch,
    previousEpoch,
    publicKey,
    keyFingerprint,
  };
}

/**
 * @param {Enrollment} cfg
 * @param {VenueIdentity} self
 * @param {LocalReader} read
 */
function transportCredentials(cfg, self, read) {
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
  return tls;
}

/**
 * @param {Enrollment} p
 * @param {boolean} simulator
 */
function peerDirections(p, simulator) {
  const send = simulator ? p.sendSimulatorSamples : p.sendCaseRegister;
  const receive = simulator ? p.receiveSimulatorSamples : p.receiveCaseRegister;
  if (
    simulator &&
    (send === receive || p.sendCaseRegister || p.receiveCaseRegister || p.batchCaseRegister || p.liveCaseNotices)
  )
    throw new Error('Specify one direction for simulator originals.');
  return { send, receive };
}

/**
 * Notices require the batch profile. Both flags may be absent from earlier enrollments.
 * @param {Enrollment} peer
 */
function validProfiles({ batchCaseRegister, liveCaseNotices }) {
  return (
    (batchCaseRegister === undefined || typeof batchCaseRegister === 'boolean') &&
    (liveCaseNotices === undefined || typeof liveCaseNotices === 'boolean') &&
    (!liveCaseNotices || batchCaseRegister === true)
  );
}

/**
 * @param {Enrollment} cfg
 * @param {VenueIdentity} self
 * @param {LocalReader} read
 * @param {boolean} simulator
 */
function registeredPeers(cfg, self, read, simulator) {
  /** @type {Map<string, VenuePeer>} */
  const peers = new Map();
  const keys = new Set([self.keyFingerprint]);
  if (simulator && cfg.peers.length !== 1) throw new Error('Register one capture and one personal history receiver.');
  for (const p of cfg.peers) {
    const { send, receive } = peerDirections(p, simulator);
    if (
      (p.workspaceId !== undefined && p.workspaceId !== cfg.workspaceId) ||
      (p.meetId !== undefined && p.meetId !== cfg.meetId)
    )
      throw new Error('Venue peer belongs to another workspace or meet');
    const peer = venueIdentity(p, createPublicKey(read(p.publicKeyFile)));
    if (
      peer.id === self.id ||
      peers.has(peer.id) ||
      keys.has(peer.keyFingerprint) ||
      typeof send !== 'boolean' ||
      typeof receive !== 'boolean' ||
      !validProfiles(p) ||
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
  return peers;
}

/**
 * @param {string} filename
 * @param {{workspaceId: string, meetId: string, nodeId?: string}} expected
 */
export function readVenueConfig(filename, { workspaceId, meetId, nodeId }, simulator = false) {
  const base = dirname(resolve(filename));
  const cfg = readVenueDocument(filename);
  if (cfg.workspaceId !== workspaceId || cfg.meetId !== meetId)
    throw new Error('Venue exchange belongs to another workspace or meet');
  const broker = brokerUrl(cfg.broker);
  const read = (p) => readKeyMaterial(resolve(base, p));
  const privateKey = createPrivateKey(read(cfg.signingKeyFile));
  const self = venueIdentity(cfg, createPublicKey(privateKey));
  if (!Array.isArray(cfg.peers) || !cfg.peers.length || cfg.peers.length > 128)
    throw new Error('Specify 1 to 128 venue peers');
  if (nodeId !== undefined && nodeId !== self.id) throw new Error('Venue identity differs from the Node identity');
  const tls = transportCredentials(cfg, self, read);
  const peers = registeredPeers(cfg, self, read, simulator);
  return { workspaceId, meetId, self, peers, privateKey, broker, tls, simulator };
}
