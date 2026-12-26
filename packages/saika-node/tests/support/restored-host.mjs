// SPDX-License-Identifier: Apache-2.0
// @ts-check
// A restored ledger copy served for inspection, as an operator does after restoring an archive: the copy runs in
// RECOVERY or REPLAY under a service and client identity separate from the active office.
//
//   await inspectRestored(node, async (inspectAs) => {
//     inspectAs(cashier);
//     assert.deepEqual((await node.call('GET', feePath)).body, movement);
//   });
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

import { restoreArchive } from '../../src/records/archive/archive-snapshot.mjs';

import { archiveLedger } from './archive-cli.mjs';
import { certificates } from './certificates.mjs';

/**
 * Creates a separate inspection identity in `node.dir/inspection` (its own CA, server and client certificates,
 * bearer token and grants file) and switches the harness client to it. The service configuration is left to the
 * caller: `grants` and `service` name the files to configure.
 * @param {any} node The value returned by startTestNode.
 */
export function inspectionIdentity(node) {
  const directory = join(node.dir, 'inspection');
  mkdirSync(directory);
  certificates(directory);
  const bearer = randomBytes(32).toString('hex');
  node.client = { directory, bearer };
  const credentials = {
    certificateFingerprint256: new X509Certificate(readFileSync(join(directory, 'client.pem'))).fingerprint256,
    tokenSha256: createHash('sha256').update(bearer).digest('hex'),
  };
  const grants = join(directory, 'grants.json');
  return {
    grants,
    /** The CA, certificate and key of the inspection service, as node configuration fields. */
    service: { ca: join(directory, 'ca.pem'), cert: join(directory, 'server.pem'), key: join(directory, 'server.key') },
    /**
     * Grants the inspection client the permission, person and cases of each actor; no actor removes every grant.
     * @param {...object} actors
     */
    grant: (...actors) => writeFileSync(grants, JSON.stringify(actors.map((actor) => ({ ...actor, ...credentials })))),
  };
}

/**
 * Archives the node's ledger, restores the archive and serves the restored copy in RECOVERY and then in REPLAY
 * under a separate inspection identity, running `check` in each mode. The node is stopped first; afterwards its
 * configuration and client point at the restored copy and the inspection identity.
 * @param {any} node The value returned by startTestNode.
 * @param {(inspectAs: (...actors: object[]) => void, mode: 'RECOVERY' | 'REPLAY') => Promise<void>} check Reads
 *   the restored records through `node.call` and `node.send`; `inspectAs` grants the inspection client the
 *   permission, person and cases of the given actors.
 * @returns {Promise<{ path: string, sha256: string }>} The archive that was restored.
 */
export async function inspectRestored(node, check) {
  if (node.server?.listening) await node.stop();
  const { config, dir } = node;
  const archive = await archiveLedger(resolve(dir, config.database), dir, 'inspection-archive');
  const restored = join(dir, 'inspection-restored');
  await restoreArchive(archive.path, restored, { sha256: archive.sha256 });
  const inspection = inspectionIdentity(node);
  Object.assign(config, {
    database: join(restored, 'recovery', 'ledger.sqlite3'),
    grants: inspection.grants,
    // A missing file: a restored copy does not read the production venue configuration.
    venueSync: join(dir, 'unavailable-production-venue.json'),
    profileId: randomUUID(),
    ...inspection.service,
  });
  for (const mode of /** @type {const} */ (['RECOVERY', 'REPLAY'])) {
    inspection.grant();
    await node.start(mode);
    try {
      await check(inspection.grant, mode);
    } finally {
      await node.stop();
    }
  }
  return { path: archive.path, sha256: archive.sha256 };
}
