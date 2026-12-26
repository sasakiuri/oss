// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';

import { runCli } from './app/cli.mjs';
import { NodeStore } from './app/node-store.mjs';
import { createArchive, restoreArchive, verifyArchive } from './records/archive/archive-snapshot.mjs';

async function rehearse(directory) {
  await mkdir(directory, { mode: 0o700 });
  const identity = { workspaceId: randomUUID(), meetId: randomUUID() };
  const owner = randomUUID();
  const scope = { meetId: identity.meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const source = join(directory, 'practice.sqlite3');
  const backup = join(directory, 'backup');
  const restored = join(directory, 'restored');

  async function fileOriginal(store, number) {
    const bytes = Buffer.from(`Recovery exercise · synthetic office register · ${number}\n`);
    await writeFile(join(directory, number + '.txt'), bytes, { flag: 'wx', mode: 0o600 });
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const upload = {
      uploadId: randomUUID(),
      scope,
      mediaType: 'text/plain',
      expectedSize: String(bytes.length),
      expectedDigest: digest,
    };
    store.blobs.begin(identity.workspaceId, owner, upload, new Date(Date.now() + 60_000).toISOString());
    store.blobs.put(identity.workspaceId, owner, upload.uploadId, 0, bytes.length, bytes);
    store.blobs.complete(identity.workspaceId, owner, upload);
    return { number, digest };
  }

  const ledger = new NodeStore({ ...identity, mode: 'ACTIVE', database: source });
  let first, later, archive;
  try {
    first = await fileOriginal(ledger, 'PAPER-001');
    archive = await createArchive(source, backup);
    later = await fileOriginal(ledger, 'PAPER-002');
  } finally {
    ledger.close();
  }
  const archiveSha256 = archive.file.sha256;
  await verifyArchive(backup, { sha256: archiveSha256 });
  const receipt = await restoreArchive(backup, restored, { sha256: archiveSha256 });
  assert.equal(receipt.state, 'RECOVERY_HOLD');
  const inspection = new NodeStore({
    ...identity,
    mode: 'RECOVERY',
    database: join(restored, 'recovery', 'ledger.sqlite3'),
  });
  try {
    const read = (digest) => inspection.blobs.content(identity.workspaceId, owner, digest, scope);
    assert.deepEqual(
      Buffer.concat(Array.from(read(first.digest).chunks)),
      await readFile(join(directory, first.number + '.txt')),
    );
    assert.throws(() => read(later.digest), { code: 'NOT_FOUND' });
  } finally {
    inspection.close();
  }
  return {
    directory,
    archiveSha256,
    state: receipt.state,
    recoveredOriginals: [first.number],
    outsideBackup: [later.number],
  };
}

runCli(import.meta.main, async () => {
  if (process.argv.length !== 3) throw new Error('Usage: recovery-drill.mjs NEW_DIRECTORY');
  console.log(JSON.stringify(await rehearse(resolve(process.argv[2])), null, 2));
});
