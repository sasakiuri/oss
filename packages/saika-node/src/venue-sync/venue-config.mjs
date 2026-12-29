// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { X509Certificate, createHash, createPrivateKey, createPublicKey } from 'node:crypto';
import { dirname, resolve } from 'node:path';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readBoundedFile, readKeyMaterial } from '../ledger/local-file.mjs';
import { validateRecord } from '../wire.mjs';

/**
 * Venue enrollment and witness files use the same restricted JSON profile as the exchange.
 * @returns {Record<string, any>}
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
  const read = (p) => readKeyMaterial(resolve(base, p));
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
