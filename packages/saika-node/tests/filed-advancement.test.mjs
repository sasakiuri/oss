// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { migrateLedger } from '../src/ledger/schema.mjs';
import { filedAdvancement } from '../src/records/procedures/filed-advancement.mjs';
import { problem } from '../src/wire.mjs';

test('an advancement whose ruling names a publication without issued standings is a 409 source mismatch', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateLedger(db);
  const actor = { workspaceId: randomUUID(), meetId: randomUUID(), personId: randomUUID(), principalId: randomUUID() };
  const ruling = { publicationId: randomUUID(), roundId: randomUUID(), revisedListDigest: 'sha256:' + '0'.repeat(64) };
  const payload = {
    advancementId: randomUUID(),
    resultCandidateIds: [randomUUID()],
    startListDigest: ruling.revisedListDigest,
    authorityDecisionId: randomUUID(),
    expectedAdvancementRevision: '0',
  };
  const confirm = () =>
    filedAdvancement(db, actor, { decisionId: randomUUID() }, ruling, payload, {}, new Date().toISOString());
  assert.throws(confirm, (error) => {
    const { status, body } = problem(error);
    assert.deepEqual({ status, code: body.code }, { status: 409, code: 'ADVANCEMENT_SOURCE_MISMATCH' });
    return true;
  });
});
