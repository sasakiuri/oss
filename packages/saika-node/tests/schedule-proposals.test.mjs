// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { migrateLedger } from '../src/ledger/schema.mjs';
import { ScheduleProposals } from '../src/records/office/schedule-proposals.mjs';

test('a new proposal register has no draft or cross-person records to disclose', () => {
  const db = new DatabaseSync(':memory:');
  try {
    const opaque = {
      workspaceId: randomUUID(),
      meetId: randomUUID(),
      principalId: randomUUID(),
      personId: randomUUID(),
    };
    // A ledger from before the register has no table.
    const earlier = new ScheduleProposals(db, { blobs: {} });
    assert.equal(earlier.available, false);
    assert.deepEqual(earlier.list(opaque, null, 20), []);
    migrateLedger(db);
    const proposals = new ScheduleProposals(db, { blobs: {} });
    assert.equal(proposals.available, true);
    assert.deepEqual(proposals.list(opaque, null, 20), []);
    assert.throws(() => proposals.get(opaque, randomUUID()), { code: 'NOT_FOUND' });
  } finally {
    db.close();
  }
});
