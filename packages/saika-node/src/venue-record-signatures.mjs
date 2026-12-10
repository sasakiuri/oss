// SPDX-License-Identifier: MIT
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { ApiError, validateRecord } from './wire.mjs';

const editionFields = [
  'resultOwner',
  'workspaceId',
  'meetId',
  'scopeId',
  'venueId',
  'sourceEpoch',
  'submissionId',
  'sourceRevision',
  'previousSubmissionId',
  'manifestDigest',
  'registerDigest',
];

function bytes(kind, value) {
  return canonicalizeWireJson(Buffer.from(JSON.stringify({ domain: 'saika.archived-results.v1/' + kind, value })));
}

function signRecord(kind, value, key) {
  return validateRecord(kind, { ...value, signature: sign(null, bytes(kind, value), key).toString('base64url') });
}

function verifyRecord(kind, record, key) {
  const { signature, ...value } = validateRecord(kind, record);
  const raw = Buffer.from(signature, 'base64url');
  if (raw.toString('base64url') !== signature || !verify(null, bytes(kind, value), key, raw))
    throw new ApiError(409, 'VENUE_RECORD_SIGNATURE_INVALID');
  return value;
}

export function verifyVenueEdition(attestation, record, key) {
  if (key.asymmetricKeyType !== 'ed25519') throw new ApiError(409, 'VENUE_RECORD_SIGNATURE_INVALID');
  const facts = verifyRecord('VenueEditionAttestation', attestation, key);
  for (const field of editionFields) {
    if (!isDeepStrictEqual(record[field], facts[field])) throw new ApiError(409, 'VENUE_OWNER_ATTESTATION_MISMATCH');
  }
}

export function readVenueRecordKeys(base, config) {
  const self = validateRecord('VenueResultOwner', { nodeId: config.nodeId, epoch: config.ownerEpoch });
  const { signingKeyFile, issuer, owners = [] } = config.venueRecordExchange;
  const privateKey = createPrivateKey(readFileSync(resolve(base, signingKeyFile)));
  const seenIds = new Set([self.nodeId]);
  const identities = new Map();
  function checkKey(identity, key) {
    const encoded = key.export({ type: 'spki', format: 'der' }).toString('hex');
    if (key.asymmetricKeyType !== 'ed25519' || identities.has(encoded))
      throw new Error('Use a distinct Ed25519 record signing key for each enrolled Node.');
    identities.set(encoded, identity);
    return key;
  }
  checkKey(self, createPublicKey(privateKey));
  function peer({ nodeId, epoch, publicKeyFile }) {
    const identity = validateRecord('VenueResultOwner', { nodeId, epoch });
    if (seenIds.has(nodeId)) throw new Error('Duplicate venue record signing identity.');
    seenIds.add(nodeId);
    return { identity, key: checkKey(identity, createPublicKey(readFileSync(resolve(base, publicKeyFile)))) };
  }
  const authority = issuer && peer(issuer);
  const byOwner = new Map(owners.map((p) => [p.nodeId, peer(p)]));
  if (!authority && !byOwner.size) throw new Error('Enroll the issuing office or at least one venue record owner.');
  return {
    bind(db) {
      const write = db.prepare(
        'INSERT INTO venue_record_keys(node,epoch,spki) VALUES(?,?,?) ON CONFLICT(node,epoch) DO NOTHING',
      );
      const read = db.prepare(
        'SELECT node,epoch,spki FROM venue_record_keys WHERE (node=? AND epoch=?) OR (node<>? AND spki=?)',
      );
      for (const [spki, { nodeId, epoch }] of identities) {
        const bindings = read.all(nodeId, epoch, nodeId, spki);
        if (bindings.some((row) => row.node !== nodeId || row.epoch !== epoch || row.spki !== spki))
          throw new Error('The enrolled venue record identity has a different signing key or Node.');
        write.run(nodeId, epoch, spki);
      }
    },
    isLocal(owner) {
      return isDeepStrictEqual(self, owner);
    },
    requiresOwner(owner) {
      return byOwner.has(owner?.nodeId);
    },
    attest(record) {
      if (!isDeepStrictEqual(record.resultOwner, self)) throw new ApiError(409, 'VENUE_OWNER_ATTESTATION_MISMATCH');
      const facts = Object.fromEntries(
        [...editionFields, 'confirmedByPersonId', 'appointmentId', 'appointmentGeneration', 'receivedAt'].map(
          (field) => [field, record[field]],
        ),
      );
      return signRecord('VenueEditionAttestation', facts, privateKey);
    },
    verifySourceIndex({ document, signature }) {
      const route = byOwner.get(document.routeId);
      if (!route || route.identity.epoch !== document.routeEpoch)
        throw new ApiError(409, 'ARCHIVE_SOURCE_INDEX_AUTHORITY_REQUIRED');
      const raw = Buffer.from(signature, 'base64');
      if (raw.toString('base64') !== signature || !verify(null, bytes('ArchivedSourceIndex', document), route.key, raw))
        throw new ApiError(409, 'ARCHIVE_SOURCE_INDEX_SIGNATURE_INVALID');
    },
    verifyEdition(attestation, record) {
      const peer = byOwner.get(record.resultOwner?.nodeId);
      if (!peer || !isDeepStrictEqual(peer.identity, record.resultOwner) || !attestation)
        throw new ApiError(409, 'VENUE_OWNER_ATTESTATION_REQUIRED');
      verifyVenueEdition(attestation, record, peer.key);
    },
    issue(order) {
      const peer = byOwner.get(order.input.resultOwner.nodeId);
      if (!peer || !isDeepStrictEqual(peer.identity, order.input.resultOwner))
        throw new ApiError(409, 'VENUE_OWNER_NOT_ENROLLED');
      return signRecord('ArchivedEntryOrder', { ...order, issuer: self }, privateKey);
    },
    verifyOrder(record) {
      if (
        !authority ||
        !isDeepStrictEqual(record.issuer, authority.identity) ||
        !isDeepStrictEqual(record.input.resultOwner, self)
      )
        throw new ApiError(409, 'ENTRY_ORDER_ISSUER_MISMATCH');
      return verifyRecord('ArchivedEntryOrder', record, authority.key);
    },
  };
}
