// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';

import { createLedgerSection } from '../ledger/schema.mjs';
import { decodeSignature, encodeSignature, verifySignature } from '../records/evidence/signed-statement.mjs';
import { validateRecord } from '../wire.mjs';

export function encodedKey(key) {
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('The venue authority witness requires an Ed25519 key.');
  return key.export({ type: 'spki', format: 'der' }).toString('base64');
}

export function verificationKey(encoded) {
  const key = createPublicKey({ key: Buffer.from(encoded, 'base64'), type: 'spki', format: 'der' });
  if (encodedKey(key) !== encoded) throw new Error('Invalid venue authority verification key.');
  return key;
}

export function fenceStatement(action, request) {
  const { workspaceId, meetId, nodeId, epoch, sessionKey, witnessKey } = request;
  for (const id of [workspaceId, meetId, nodeId, epoch]) validateRecord('Id', id);
  return Buffer.from(
    JSON.stringify(['saika.venue-authority.v1', action, workspaceId, meetId, nodeId, epoch, sessionKey, witnessKey]),
  );
}

function publish(path, record) {
  const temporary = path + '.' + randomUUID();
  try {
    writeFileSync(temporary, JSON.stringify(record) + '\n', { flag: 'wx', mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function openVenueAuthorityFence(db, config, local) {
  const { database, workspaceId, meetId } = config;
  const configured = config.venueAuthorityWitnessPublicKey;
  createLedgerSection(db, 'venue-authority-witness');
  if (configured !== undefined) {
    verificationKey(configured);
    db.prepare('INSERT INTO venue_authority_witness VALUES(?,?) ON CONFLICT(node) DO NOTHING').run(
      local.node,
      configured,
    );
  }
  const pinned = db.prepare('SELECT spki FROM venue_authority_witness WHERE node=?').get(local.node)?.spki;
  if (configured !== undefined && configured !== pinned)
    throw new Error('The enrolled venue authority witness differs.');
  if (!pinned) return { permits: () => false };
  const witness = verificationKey(pinned);
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const request = {
    workspaceId,
    meetId,
    nodeId: local.node,
    epoch: local.epoch,
    sessionKey: encodedKey(publicKey),
    witnessKey: pinned,
  };
  const challenge = fenceStatement('permit', request);
  publish(database + '.authority-request.json', request);
  let permitted = false;
  return {
    permits() {
      if (permitted) return true;
      const file = database + '.authority-permit.json';
      try {
        const st = statSync(file);
        if (!st.isFile() || st.size > 8192) return false;
        const permit = JSON.parse(readFileSync(file, 'utf8'));
        permitted = verifySignature(challenge, witness, decodeSignature(permit.signature, 'base64', 'lenient'));
      } catch (error) {
        if (error.code !== 'ENOENT' && !(error instanceof SyntaxError || error instanceof TypeError)) throw error;
      }
      return permitted;
    },
    // Called after closing the ledger and before releasing its local writer lock.
    stopped() {
      permitted = false;
      const signature = encodeSignature(fenceStatement('stopped', request), privateKey, 'base64');
      publish(database + '.authority-stopped.json', { request, signature });
    },
  };
}
