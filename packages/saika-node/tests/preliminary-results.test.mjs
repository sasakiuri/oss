// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { checkResultCases, reviewCases } from '../src/records/results/result-case-review.mjs';

test('preliminary review distinguishes protests, pending decision application and other open cases in the selected scope', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  db.exec(`CREATE TABLE case_receipts(workspace TEXT,meet_id TEXT,case_id TEXT,record TEXT);
    CREATE TABLE procedure_records(workspace TEXT,case_id TEXT,kind TEXT,id TEXT,version INTEGER,record TEXT);`);
  const workspace = randomUUID(),
    meetId = randomUUID();
  const scope = { meetId, coverage: 'EVENTS', eventIds: [randomUUID()], roundIds: [], cellIds: [], attemptIds: [] };
  const store = { db, entries: { project: (_workspace, receipt) => receipt }, venueResults: undefined };
  function filing(caseKind, lifecycle, targetScope = scope, decisionHeadId = null) {
    const caseId = randomUUID();
    const record = {
      caseId,
      scope: targetScope,
      caseKind,
      lifecycle,
      decisionHeadId,
      caseRevision: '1',
      caseDigest: 'sha256:' + '1'.repeat(64),
    };
    db.prepare('INSERT INTO case_receipts VALUES(?,?,?,?)').run(workspace, meetId, caseId, JSON.stringify(record));
    return caseId;
  }
  function observe() {
    const protests = new Set();
    const caseReview = reviewCases(store, workspace, scope, protests);
    return { protests, caseReview };
  }
  const preliminary = {
    purpose: /** @type {const} */ ('PRELIMINARY_RESULTS'),
    procedure: { allowAnnotatedUnresolvedProtests: true, requireAllRelatedDecisionEffectsApplied: false },
  };
  const general = filing('GENERAL_PROTEST', 'DELIBERATING');
  const score = filing('SCORE_PROTEST', 'ROUTED');
  filing('OTHER', 'OPEN', { ...scope, eventIds: [randomUUID()] });
  const decision = randomUUID(),
    decided = filing('SCORE_PROTEST', 'DECIDED', scope, decision);
  const pendingTarget = randomUUID();
  const status = {
    currentHeadId: decision,
    reviewStatus: 'CURRENT',
    effectStatus: 'PARTIALLY_APPLIED',
    pendingTargetIds: [pendingTarget],
    stayedEffectIds: [],
  };
  const save = (kind, record, version) =>
    db
      .prepare('INSERT INTO procedure_records VALUES(?,?,?,?,?,?)')
      .run(workspace, decided, kind, decision, version, JSON.stringify(record));
  save('decision-status', status, 1);
  save('decision-outbox', { applicationState: 'PARTIALLY_APPLIED' }, 1);
  const { caseReview, protests } = observe();
  assert.deepEqual(protests, new Set([general, score]));
  assert.equal(caseReview.applicationPending, '1');
  assert.equal(caseReview.blockingCases, '0');
  checkResultCases({ ...preliminary, caseReview });
  assert.throws(
    () =>
      checkResultCases({
        ...preliminary,
        caseReview,
        procedure: { ...preliminary.procedure, requireAllRelatedDecisionEffectsApplied: true },
      }),
    { code: 'RESULT_APPLICATION_PENDING' },
  );
  assert.throws(
    () =>
      checkResultCases({
        ...preliminary,
        caseReview,
        procedure: { ...preliminary.procedure, allowAnnotatedUnresolvedProtests: false },
      }),
    { code: 'RESULT_CASE_REVIEW_PENDING' },
  );
  assert.throws(() => checkResultCases({ purpose: 'FINAL_RESULTS', caseReview }), {
    code: 'RESULT_CASE_REVIEW_PENDING',
  });
  save('decision-status', { ...status, stayedEffectIds: [randomUUID()] }, 2);
  assert.equal(observe().caseReview.blockingCases, '1');
  save('decision-status', { ...status, effectStatus: 'APPLIED', pendingTargetIds: [] }, 3);
  save('decision-outbox', { applicationState: 'APPLIED' }, 2);
  assert.equal(observe().caseReview.applicationPending, '0');
  // A closure does not exempt a missing application record from integrity checks, even for a preliminary issue.
  const closed = filing('SCORE_PROTEST', 'CLOSED', scope, randomUUID());
  db.prepare(
    "UPDATE case_receipts SET record=json_set(record,'$.closureRecord',json_object('closure','RESOLVED')) WHERE case_id=?",
  ).run(closed);
  assert.equal(observe().caseReview.blockingCases, '1');
  filing('AUTHORITY_CONFLICT', 'OPEN');
  assert.equal(observe().caseReview.blockingCases, '2');
  assert.throws(() => checkResultCases({ ...preliminary, caseReview: observe().caseReview }), {
    code: 'RESULT_CASE_REVIEW_PENDING',
  });
});
