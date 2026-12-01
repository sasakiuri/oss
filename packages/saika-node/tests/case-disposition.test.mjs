// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { sample, setup } from './support/deliberation.mjs';
import { VenueStore } from '../src/venue-sync/store.mjs';

function external(t) {
  const env = setup(
    t,
    { method: 'EXTERNAL_RECORD_ONLY', referralAuthorities: ['Classification office'] },
    { receipt: { caseKind: 'CLASSIFICATION_REFERRAL' } },
  );
  const { caseId, policy, scope, officials, evidence, workspace, store, clerk, entries } = env;
  const act = (operation, payload, actor = officials[0], targetId = caseId) =>
    store.apply(workspace, actor, {
      operation,
      payload,
      targetId,
      commandId: randomUUID(),
      schemaVersion: '3.0',
      workspaceId: workspace,
      expiresAt: new Date(Date.now() + 60000).toISOString(),
    });
  const route = (id = caseId) =>
    act(
      'RouteCase',
      {
        ...sample('RouteCase'),
        caseId: id,
        expectedCaseRevision: '1',
        policyId: policy.policyId,
        bodyId: null,
        admissibility: 'UNDECIDED',
      },
      officials[0],
      id,
    );
  route();
  const refer = (extra = {}) =>
    act('ReferToExternalAuthority', {
      caseId,
      expectedCaseRevision: '2',
      authorityName: 'Classification office',
      reason: 'Specialist jurisdiction',
      affectedScope: scope,
      evidenceRefs: [evidence],
      ...extra,
    });
  const read = () => entries.getCase(workspace, clerk, caseId);
  const closing = () => ({
    caseId,
    expectedCaseRevision: read().caseRevision,
    closure: 'CLOSED_UNRESOLVED',
    decisionId: null,
    noticeIds: [],
    applicationBarrierId: null,
    reason: 'The venue has closed; the specialist accepted custody.',
    handover: {
      referralId: read().referral.referralId,
      responsiblePersonId: randomUUID(),
      nextAction: 'Contact the party once the specialist has reviewed the original.',
      outstandingObligations: ['Specialist review'],
      acceptanceEvidence: [evidence],
      notificationEvidence: [evidence],
    },
  });
  return { ...env, act, refer, read, closing, route };
}

test('an external-only case keeps its receipt, custody, notice and outstanding work through closure', (t) => {
  const e = external(t);
  const original = e.read();
  const actions = () => e.store.caseDesk(e.workspace, e.officials[0], e.caseId).deskActions;
  assert.deepEqual(actions().referralAuthorities, ['Classification office']);
  assert.throws(() => e.refer({ authorityName: 'Unregistered recipient' }), { code: 'REFERRAL_DESTINATION_MISMATCH' });
  assert.throws(() => e.refer({ affectedScope: { ...e.scope, meetId: randomUUID() } }), {
    code: 'REFERRAL_SCOPE_MISMATCH',
  });
  assert.throws(() => e.refer({ expectedCaseRevision: '1' }), { code: 'CASE_REVISION_MISMATCH' });
  assert.throws(() => e.freeze(), { code: 'JURISDICTION_MISMATCH' });
  e.refer();
  assert.equal(e.read().lifecycle, 'REFERRED');
  assert.equal(actions().canCloseHandover, true);
  assert.equal(actions().canCloseAfterReferral, true);
  const x = e.closing();
  assert.throws(() => e.act('CloseProcedureCase', { ...x, closure: 'RESOLVED' }), { code: 'CLOSURE_BASIS_MISMATCH' });
  assert.throws(() => e.act('CloseProcedureCase', { ...x, closure: 'REFERRED' }), {
    code: 'HANDOVER_OBLIGATIONS_REQUIRED',
  });
  assert.throws(
    () =>
      e.act('CloseProcedureCase', {
        ...x,
        handover: { ...x.handover, acceptanceEvidence: [{ ...e.evidence, kind: 'DOCUMENT' }] },
      }),
    { code: 'HANDOVER_PROOF_REQUIRED' },
  );
  assert.throws(() =>
    e.act('CloseProcedureCase', {
      ...x,
      handover: { ...x.handover, notificationEvidence: [{ ...e.evidence, digest: 'sha256:' + 'f'.repeat(64) }] },
    }),
  );
  const submission = { ...sample('RecordPartySubmission'), caseId: e.caseId, expectedCaseRevision: '3' };
  e.entries.append(
    e.workspace,
    e.clerk,
    { operation: 'RecordPartySubmission', payload: submission, commandId: randomUUID() },
    Buffer.from('submitted'),
  );
  assert.equal(actions().canCloseHandover, false);
  assert.throws(() => e.act('CloseProcedureCase', { ...x, expectedCaseRevision: '4' }), {
    code: 'CURRENT_REFERRAL_REQUIRED',
  });
  e.refer({ expectedCaseRevision: '4' });
  const closure = e.closing();
  e.act('CloseProcedureCase', closure);
  const closed = e.read();
  assert.equal(closed.receiptNumber, original.receiptNumber);
  assert.equal(closed.admissibility, 'UNDECIDED');
  assert.equal(closed.lifecycle, 'CLOSED');
  assert.equal(closed.closureRecord.closure, 'CLOSED_UNRESOLVED');
  assert.deepEqual(closed.closureRecord.handover, closure.handover);
  assert.deepEqual(actions().referralAuthorities, []);
  assert.throws(() => e.refer({ expectedCaseRevision: closed.caseRevision }), { code: 'CASE_CLOSED' });
  assert.throws(
    () =>
      e.entries.append(
        e.workspace,
        e.clerk,
        {
          operation: 'RecordPartySubmission',
          payload: { ...submission, text: 'New allegation' },
          commandId: randomUUID(),
        },
        Buffer.from('new'),
      ),
    { code: 'CASE_CLOSED' },
  );
});

test('links are atomic across assignments, preserve each receipt and hide unrelated private cases', (t) => {
  const e = external(t);
  const secondId = randomUUID();
  const secondClerk = { ...e.clerk, principalId: randomUUID() };
  const second = e.cases.receive(e.workspace, secondClerk, {
    ...e.receipt,
    caseId: secondId,
    facts: 'Independent second report',
  });
  e.officials[0].caseIds.push(secondId);
  e.route(secondId);
  const x = {
    caseIds: [e.caseId, secondId],
    relation: 'SAME_INCIDENT',
    reason: 'Same occurrence, separate statements',
  };
  assert.throws(() => e.act('LinkCases', x, e.officials[1]), { code: 'NOT_FOUND' });
  assert.equal(e.read().caseRevision, '2');
  assert.throws(() => e.act('LinkCases', { ...x, relation: 'APPEAL_OF' }), { code: 'APPEAL_LINK_MISMATCH' });
  assert.throws(() => e.act('LinkCases', { ...x, caseIds: [e.caseId, e.caseId] }), { code: 'INVALID_CASE_LINK' });
  e.act('LinkCases', x);
  e.act('LinkCases', x);
  const both = (id) => e.store.get(e.workspace, e.officials[0], 'cases', id);
  assert.deepEqual(both(e.caseId).relatedCaseIds, [secondId]);
  assert.deepEqual(both(secondId).relatedCaseIds, [e.caseId]);
  assert.equal(both(secondId).receiptNumber, second.receiptNumber);
  assert.equal(both(secondId).facts, second.facts);
  assert.equal(both(secondId).caseRevision, '3');
  assert.deepEqual(e.read().relatedCaseIds, []);
  assert.deepEqual(e.store.get(e.workspace, e.officials[1], 'cases', e.caseId).relatedCaseIds, []);
});

test('venue markers catch up missed procedural revisions and roll back with a failed handover', (t) => {
  const e = external(t);
  const self = { id: randomUUID(), epoch: randomUUID(), keyFingerprint: 'a'.repeat(64) };
  const peer = { id: randomUUID(), epoch: randomUUID(), keyFingerprint: 'b'.repeat(64), send: true };
  const config = { workspaceId: e.workspace, meetId: e.scope.meetId, self, peers: new Map([[peer.id, peer]]) };
  const venue = new VenueStore(e.db, config);
  assert.equal(venue.frontier(self), 2n);
  e.store.onCaseRevision = (marker) => venue.enqueue(marker);
  e.refer();
  const marker = JSON.parse(venue.event(self, 3n).record);
  assert.deepEqual(marker, {
    type: 'CASE_REGISTER',
    caseId: e.caseId,
    receiptNumber: e.read().receiptNumber,
    caseRevision: '3',
    caseDigest: e.read().caseDigest,
  });
  const close = e.closing();
  e.db.exec("CREATE TRIGGER refuse_marker BEFORE INSERT ON venue_events BEGIN SELECT RAISE(ABORT,'storage full'); END");
  assert.throws(() => e.act('CloseProcedureCase', close), /storage full/);
  assert.equal(e.read().lifecycle, 'REFERRED');
  assert.equal(venue.frontier(self), 3n);
  e.db.exec('DROP TRIGGER refuse_marker');
  e.act('CloseProcedureCase', close);
  venue.catchUp();
  assert.equal(venue.frontier(self), 4n);
  assert.equal(JSON.parse(venue.event(self, 4n).record).caseDigest, e.read().caseDigest);
});
