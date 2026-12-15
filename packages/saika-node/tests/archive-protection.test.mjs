// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readProtectionStatus } from '../src/archive-protection.mjs';

test('an interrupted backup leaves the last confirmed scope and recovery point visible', async (t) => {
  const folder = await mkdtemp(join(tmpdir(), 'saika-protection-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  const archiveRoot = join(folder, 'backup');
  const start = 1_800_000_000_000;
  const id = start + '-00000000-0000-4000-8000-000000000001';
  const sourcePath = join(folder, 'ledger.sqlite');
  const series = { archiveRoot, sourcePath, workspaceId: 'workspace', meetId: 'meet' };
  const receipt = {
    format: 'saika-office-protection-v1',
    id,
    archiveRoot,
    workspaceId: series.workspaceId,
    meetId: series.meetId,
    media: { sourcePath },
    archiveSha256: 'a'.repeat(64),
    snapshotStartedMs: start,
    confirmedMs: start + 20,
    coverage: { cases: { count: 2, firstReceipt: 'first', lastReceipt: 'second' }, streams: [] },
  };
  const inspect = (time) => readProtectionStatus(archiveRoot, folder, time);
  assert.equal((await inspect(start)).state, 'NO_VERIFIED_ARCHIVE');
  await mkdir(join(folder, 'series', 'evidence'), { recursive: true });
  await writeFile(join(folder, 'series', 'evidence', 'identity.json'), JSON.stringify(series));
  await mkdir(join(folder, id, 'evidence'), { recursive: true });
  await writeFile(join(folder, id, 'evidence', 'receipt.json'), JSON.stringify(receipt));
  await mkdir(join(folder, start + 100 + id.slice(13)));
  assert.equal((await inspect(start + 300_000)).state, 'WITHIN_TARGET');
  const overdue = await inspect(start + 300_001);
  assert.equal(overdue.state, 'RECOVERY_POINT_OVERDUE');
  assert.equal(overdue.recoveryPointAgeMs, 300_001);
  assert.deepEqual(overdue.lastVerified, receipt);
  assert.equal((await inspect(start - 1)).recoveryPointAgeMs, null);
  await assert.rejects(readProtectionStatus(join(folder, 'other'), folder), /backup series/);
});
