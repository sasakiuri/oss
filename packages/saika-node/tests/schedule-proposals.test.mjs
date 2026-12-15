// SPDX-License-Identifier: MIT
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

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
    const earlier = new ScheduleProposals(db, { blobs: {}, readOnly: true });
    assert.deepEqual(earlier.list(opaque, null, 20), []);
    const proposals = new ScheduleProposals(db, { blobs: {} });
    assert.deepEqual(proposals.list(opaque, null, 20), []);
    assert.throws(() => proposals.get(opaque, randomUUID()), { code: 'NOT_FOUND' });
  } finally {
    db.close();
  }
});
