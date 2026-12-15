// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { backup } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };

import { createArchive, restoreArchive, verifyArchive } from '../src/archive.mjs';
import { NodeStore } from '../src/node-store.mjs';

const sample = (op) => structuredClone(fixtures.find((row) => row.operation === op).value.payload);

test('compares docket revisions from different writer epochs and identifies the first conflicting entry', async (t) => {
  const dir = await mkdtemp(join(process.env.SAIKA_TEST_WORKDIR || process.cwd(), '.office-lineage-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  const config = { workspaceId: randomUUID(), meetId: randomUUID(), mode: 'ACTIVE', blobQuotaBytes: 2048 };
  const clerk = { ...config, permission: 'case-clerk', principalId: randomUUID(), personId: randomUUID() };
  const caseId = randomUUID();
  const submit = (store, op, payload) =>
    store.submit(
      clerk,
      Buffer.from(
        JSON.stringify({
          schemaVersion: '3.0',
          commandId: randomUUID(),
          operation: op,
          targetId: caseId,
          workspaceId: config.workspaceId,
          expiresAt: new Date(Date.now() + 60000).toISOString(),
          payload,
        }),
      ),
    );
  const archive = async (store, name) => {
    const path = join(dir, name);
    const { file } = await createArchive(store.config.database, path);
    return { path, digest: file.sha256 };
  };
  const read = (left, right, id = caseId, expect = 2) => {
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../src/archive.mjs', import.meta.url)),
        'compare-case',
        left.path,
        right.path,
        '--case',
        id,
        '--sha256',
        left.digest,
        '--other-sha256',
        right.digest,
      ],
      { encoding: 'utf8' },
    );
    assert.equal(result.status, expect, result.stderr);
    return expect === 1 ? result.stderr : JSON.parse(result.stdout);
  };
  const source = new NodeStore({ ...config, database: join(dir, 'initial.db') });
  let initial;
  try {
    const filing = sample('RecordCaseReceipt');
    filing.scope.meetId = config.meetId;
    submit(source, 'RecordCaseReceipt', { ...filing, caseId, caseKind: 'OTHER', facts: 'Private base statement' });
    initial = await archive(source, 'common');
    for (const name of ['left', 'right']) await backup(source.db, join(dir, name + '.db'));
  } finally {
    source.close();
  }
  const nodeId = randomUUID();
  async function branch(name, text) {
    const ownerEpoch = randomUUID();
    const store = new NodeStore({ ...config, nodeId, ownerEpoch, database: join(dir, name + '.db') });
    try {
      const { translation: _unused, ...filing } = sample('RecordPartySubmission');
      const reply = submit(store, 'RecordPartySubmission', {
        ...filing,
        caseId,
        expectedCaseRevision: '1',
        submissionKind: 'EVIDENCE',
        text,
      });
      return { ...(await archive(store, name + '-archive')), ownerEpoch, entryId: reply.resultRef.id };
    } finally {
      store.close();
    }
  }
  const a = await branch('left', 'Private written statement from desk A');
  const b = await branch('right', 'Private written statement from desk B');
  const conflict = read(a, b);
  assert.equal(conflict.state, 'DIVERGED');
  assert.equal(conflict.caseId, caseId);
  assert.equal(conflict.commonThrough, '1');
  assert.deepEqual(conflict.left.writer, { nodeId, ownerEpoch: a.ownerEpoch });
  assert.deepEqual(conflict.right.writer, { nodeId, ownerEpoch: b.ownerEpoch });
  assert.equal(conflict.firstDifference.left.entryId, a.entryId);
  assert.equal(conflict.firstDifference.right.entryId, b.entryId);
  assert.equal(conflict.firstDifference.left.revision, '2');
  assert.notEqual(conflict.firstDifference.left.caseDigest, conflict.firstDifference.right.caseDigest);
  assert.equal(conflict.left.archiveSha256, a.digest);
  assert.equal(conflict.right.archiveSha256, b.digest);
  assert.doesNotMatch(JSON.stringify(conflict), /Private (written|base)/);
  assert.equal(read(a, a, caseId, 0).state, 'MATCH');
  const extendsOriginal = read(initial, b);
  assert.equal(extendsOriginal.state, 'RIGHT_ONLY_REVISIONS');
  assert.equal(extendsOriginal.left.writer, null);
  assert.equal(extendsOriginal.firstDifference.left, null);
  assert.equal(read(a, initial).state, 'LEFT_ONLY_REVISIONS');
  assert.equal(read(a, b, randomUUID()).state, 'MISSING');
  assert.match(read(a, { ...b, digest: a.digest }, caseId, 1), /expected archive digest/);
  const foreign = new NodeStore({ ...config, meetId: randomUUID(), database: join(dir, 'different.db') });
  try {
    assert.match(read(a, await archive(foreign, 'another-meet'), caseId, 1), /different workspace or meet/i);
  } finally {
    foreign.close();
  }
  const incomplete = new NodeStore({ ...config, nodeId, ownerEpoch: a.ownerEpoch, database: join(dir, 'left.db') });
  try {
    // A partial import contains a later entry while its preceding revision is missing.
    incomplete.db
      .prepare(`INSERT INTO procedure_case_changes VALUES(?,?,4,?)`)
      .run(
        config.workspaceId,
        caseId,
        JSON.stringify({ caseDigest: conflict.firstDifference.left.caseDigest, decisionHeadId: null }),
      );
    const partial = await archive(incomplete, 'partial-history');
    assert.match(read(partial, b, caseId, 1), /missing or duplicate revisions/);
  } finally {
    incomplete.close();
  }
  const recovery = join(dir, 'inspected-left');
  const reconstructed = await restoreArchive(a.path, recovery, a.digest);
  assert.equal(reconstructed.state, 'RECOVERY_HOLD');
  assert.throws(
    () => new NodeStore({ ...config, database: join(recovery, 'recovery', 'ledger.sqlite3') }),
    /recovery mode/,
  );
  assert.equal((await verifyArchive(a.path, a.digest)).file.sha256, a.digest);
  assert.equal((await verifyArchive(b.path, b.digest)).file.sha256, b.digest);
});
