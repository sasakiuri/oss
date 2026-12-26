// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { migrateLedger } from '../src/ledger/schema.mjs';
import { readEntryCategoryCorrection } from '../src/records/cases/entry-category-correction.mjs';
import { BlobStore } from '../src/records/evidence/blob-store.mjs';

test('a registration correction compares the two admitted editions of the same event entry', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  migrateLedger(db);
  const blobs = new BlobStore(db);
  const workspace = randomUUID(),
    owner = randomUUID(),
    eventId = randomUUID(),
    entryId = randomUUID(),
    caseId = randomUUID();
  const scope = {
    meetId: randomUUID(),
    coverage: 'EVENTS',
    eventIds: [eventId],
    roundIds: [],
    cellIds: [],
    attemptIds: [],
  };
  const original = { eventId, entryId, category: 'COMPETING', ageGroup: null, affiliation: 'East club', revision: '7' };
  function file(edition) {
    const bytes = Buffer.from(JSON.stringify(edition));
    const expectedDigest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const upload = {
      uploadId: randomUUID(),
      scope,
      expectedDigest,
      expectedSize: String(bytes.length),
      mediaType: 'application/json',
    };
    blobs.begin(workspace, owner, upload, new Date(Date.now() + 60000).toISOString());
    blobs.put(workspace, owner, upload.uploadId, 0, bytes.length, bytes);
    blobs.complete(workspace, owner, upload);
    return { kind: 'DOCUMENT', digest: expectedDigest };
  }
  const before = file(original),
    after = file({ ...original, revision: '8', category: 'OOC', affiliation: null });
  const same = file({ ...original, revision: '9' }),
    stale = file({ ...original, category: 'MQS', revision: '5' }),
    other = file({ ...original, entryId: randomUUID(), category: 'RPO', revision: '8' });
  const evidenceRefs = [before, after, same, stale, other];
  const receipt = JSON.stringify({ caseId, scope, caseKind: 'ELIGIBILITY', evidenceRefs });
  db.prepare(
    'INSERT INTO case_receipts(workspace,case_id,meet_id,owner,receipt_digest,record) VALUES(?,?,?,?,?,?)',
  ).run(
    workspace,
    caseId,
    scope.meetId,
    owner,
    'sha256:' + createHash('sha256').update(receipt).digest('hex'),
    receipt,
  );
  const entryCategoryRule = { documentId: randomUUID(), clause: 'Registration and review' };
  function review(revised) {
    const effect = {
      kind: 'MANUAL_OUTCOME_ONLY',
      target: { targetKind: 'PROCEDURE', targetId: caseId },
      payload: {
        evidenceRefs,
        entryCategoryCorrection: { eventId, entryId, originalDigest: before.digest, revisedDigest: revised.digest },
      },
    };
    return readEntryCategoryCorrection(
      db,
      blobs,
      workspace,
      { caseId, scope, ruleRefs: [entryCategoryRule], effects: [effect] },
      { entryCategoryRule },
      [],
    );
  }
  const result = review(after);
  assert.deepEqual(result.original, original);
  assert.equal(result.revised.affiliation, null);
  assert.deepEqual(result.changedFields, ['category', 'affiliation']);
  for (const paper of [same, stale, other])
    assert.throws(() => review(paper), { code: 'ENTRY_CATEGORY_SOURCE_MISMATCH' });
});
