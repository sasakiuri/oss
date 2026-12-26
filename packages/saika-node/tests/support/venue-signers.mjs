// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { readVenueRecordKeys } from '../../src/records/results/venue-record-signatures.mjs';

import { testDirectory } from './work-dir.mjs';

export function venueSigners(t) {
  const directory = testDirectory(t, 'record-signers');
  const id = randomUUID;
  function identity() {
    const pair = generateKeyPairSync('ed25519'),
      node = { nodeId: id(), epoch: id() };
    writeFileSync(join(directory, node.nodeId + '.pub'), pair.publicKey.export({ type: 'spki', format: 'pem' }));
    writeFileSync(join(directory, node.nodeId + '.key'), pair.privateKey.export({ type: 'pkcs8', format: 'pem' }), {
      mode: 0o600,
    });
    return node;
  }
  const peer = (n) => ({ ...n, publicKeyFile: n.nodeId + '.pub' });
  const load = (n, exchange) =>
    readVenueRecordKeys(directory, {
      nodeId: n.nodeId,
      ownerEpoch: n.epoch,
      venueRecordExchange: { signingKeyFile: n.nodeId + '.key', ...exchange },
    });
  const office = identity(),
    owner = identity(),
    replacement = identity();
  const issuer = load(office, { owners: [peer(owner)] }),
    venue = load(owner, { issuer: peer(office) });
  return { office, owner, replacement, issuer, venue, peer, load };
}
