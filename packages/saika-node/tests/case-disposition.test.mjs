// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { meetCaseDispositions } from '../src/records/archive/meet-case-dispositions.mjs';
import {
  canCloseDecidedCase,
  checkCaseWithdrawal,
  recordCaseDisposition,
} from '../src/records/procedures/case-disposition.mjs';
import { VenueStore } from '../src/venue-sync/store.mjs';

import { sample, setup } from './support/deliberation.mjs';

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

test('meet closure accounts for the current handover of every outstanding case', (t) => {
  const e = external(t);
  const scan = (ids) => meetCaseDispositions(e.db, e.workspace, e.scope.meetId, ids);
  assert.throws(() => scan([]), /disposition required/i);
  e.refer();
  const closure = e.closing();
  e.act('CloseProcedureCase', closure);
  const id = closure.handover.referralId;
  assert.throws(() => scan([randomUUID()]), /disposition/i);
  assert.throws(() => scan([id, id]), /duplicate/i);
  const [row] = scan([id]);
  assert.equal(row.caseId, e.caseId);
  assert.equal(row.caseDigest, e.read().caseDigest);
  assert.deepEqual(row.handover, closure.handover);
  assert.equal(row.dispositionId, id);
});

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
  assert.throws(() => e.route(), { code: 'CASE_REFERRED' });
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
  const venue = new VenueStore(e.db, { config });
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
  assert.throws(() => e.route(), { code: 'CASE_REFERRED' });
  assert.equal(venue.frontier(self), 3n);
  e.db.exec('DROP TRIGGER refuse_marker');
  e.act('CloseProcedureCase', close);
  venue.catchUp();
  assert.equal(venue.frontier(self), 4n);
  assert.equal(JSON.parse(venue.event(self, 4n).record).caseDigest, e.read().caseDigest);
});

test('a withdrawal ruling requires the authorized party’s own request in the frozen case and the adopted clause', (t) => {
  const reporter = randomUUID(),
    other = randomUUID();
  const ruleRef = {
    ...sample('RegisterAuthorityPolicy').policy.ruleRefs[0],
    verification: 'EVENT_ADOPTED',
    clause: 'Withdrawal by the reporting party',
  };
  const f = setup(
    t,
    {
      permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'],
      ruleRefs: [ruleRef],
      caseWithdrawalRule: { ruleRef, parties: ['REPORTER'] },
    },
    { receipt: { reportedByRef: reporter } },
  );
  f.route();
  const ids = [];
  const file = (partyId, submissionKind, received = sample('RecordPartySubmission').received) => {
    const entryId = randomUUID();
    const payload = {
      caseId: f.caseId,
      expectedCaseRevision: f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision,
      partyId,
      submissionKind,
      text: 'The clerk transcribed the original submission.',
      evidenceRefs: [],
      received,
    };
    const cmd = { operation: 'RecordPartySubmission', commandId: entryId, payload };
    f.entries.append(f.workspace, f.clerk, cmd, Buffer.from(JSON.stringify(cmd)));
    ids.push(entryId);
    return entryId;
  };
  const freeze = () =>
    f.get(
      f.apply('FreezeCaseRecord', {
        caseId: f.caseId,
        scope: f.scope,
        expectedCaseRevision: f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision,
        evidenceIds: [],
        partySubmissionIds: [...ids],
      }),
    );
  const statement = file(reporter, 'STATEMENT'),
    otherRequest = file(other, 'WITHDRAWAL_REQUEST'),
    firstCut = freeze();
  const propose = (cut, requestId, partyId, clause = ruleRef) =>
    f.proposal(cut, (p) => {
      p.effects[0] = {
        ...p.effects[0],
        kind: 'MANUAL_OUTCOME_ONLY',
        payload: {
          description: 'Accept the party’s request to withdraw this filing.',
          evidenceRefs: [f.evidence],
          automaticApplication: false,
          acceptedWithdrawal: { requestId, partyId, ruleRef: clause },
        },
      };
    });
  assert.throws(() => propose(firstCut, statement, reporter), { code: 'WITHDRAWAL_REQUEST_REQUIRED' });
  assert.throws(() => propose(firstCut, otherRequest, reporter), { code: 'WITHDRAWAL_REQUEST_REQUIRED' });
  assert.throws(() => propose(firstCut, otherRequest, other), { code: 'WITHDRAWAL_PARTY_NOT_AUTHORIZED' });
  const original = f.cases.get(f.workspace, f.clerk, f.caseId);
  const signedRequest = Buffer.from('The reporter requested withdrawal at 00:00:00.123456 UTC, precision 1 ms.');
  const digest = 'sha256:' + createHash('sha256').update(signedRequest).digest('hex');
  const document = {
    uploadId: randomUUID(),
    expectedDigest: digest,
    expectedSize: String(signedRequest.length),
    scope: f.scope,
    mediaType: 'text/plain',
  };
  f.blobs.begin(f.workspace, f.clerk.principalId, document, new Date(Date.now() + 60000).toISOString());
  f.blobs.put(f.workspace, f.clerk.principalId, document.uploadId, 0, signedRequest.length, signedRequest);
  f.blobs.complete(f.workspace, f.clerk.principalId, document);
  const received = {
    ...sample('RecordPartySubmission').received,
    occurredAt: '2026-11-13T00:00:00.123456Z',
    recordedAt: '2026-11-13T00:00:01Z',
    uncertaintyMs: '1',
    evidenceRefs: [{ kind: 'DOCUMENT', digest }],
  };
  const requestId = file(reporter, 'WITHDRAWAL_REQUEST', received);
  assert.throws(() => propose(firstCut, requestId, reporter), { code: 'PROPOSAL_STALE' });
  const cut = freeze();
  assert.throws(() => propose(cut, requestId, reporter, { ...ruleRef, clause: 'Other clause' }), {
    code: 'WITHDRAWAL_RULE_REQUIRED',
  });
  const proposal = propose(cut, requestId, reporter);
  const current = f.entries.getCase(f.workspace, f.clerk, f.caseId);
  const checkOriginalAt = (instant) =>
    checkCaseWithdrawal(f.db, f.workspace, current, proposal, f.policy, cut, instant);
  assert.throws(() => checkOriginalAt('2026-11-13T00:00:00.124455Z'), { code: 'WITHDRAWAL_REQUEST_TIME_UNCONFIRMED' });
  checkOriginalAt('2026-11-13T00:00:00.124456Z');
  checkOriginalAt('2026-11-13T00:00:00.125Z');
  assert.equal(proposal.effects[0].payload.acceptedWithdrawal.requestId, requestId);
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).lifecycle, 'ROUTED');
  assert.deepEqual(f.cases.get(f.workspace, f.clerk, f.caseId), original);
});

test('an inadmissibility closure requires the original appeal, its unchanged applied revision and completed review', () => {
  const target = { targetId: 'appeal', targetKind: 'PROCEDURE' };
  const current = {
    caseId: 'appeal',
    caseKind: 'APPEAL',
    lifecycle: 'DECIDED',
    admissibility: 'INADMISSIBLE',
    appealedDecisionId: 'original',
    caseRevision: '4',
    decisionHeadId: 'ruling',
  };
  const decision = {
    decisionId: 'ruling',
    appealReview: { decisionId: 'original', ordinaryAppealAllowed: false },
    proposal: {
      expectedCaseRevision: '2',
      noticePolicyId: 'service',
      appealPolicyId: 'review',
      affectedTargets: [target],
      effects: [{ kind: 'SET_ADMISSIBILITY', target, payload: { caseId: 'appeal', status: 'INADMISSIBLE' } }],
    },
  };
  const status = {
    currentHeadId: 'ruling',
    reviewStatus: 'CURRENT',
    effectStatus: 'APPLIED',
    pendingTargetIds: [],
    stayedEffectIds: [],
    noticeIds: ['notice'],
    noticeState: 'RECIPIENTS_CONFIRMED',
  };
  const bundle = {
    noticePolicies: [{ policyId: 'service', purpose: 'DECISION_SERVICE' }],
    appealPolicies: [{ policyId: 'review', ordinaryAppealAllowed: false }],
  };
  const context = {
    current,
    decision,
    status,
    bundle,
    outbox: { applicationState: 'APPLIED', applicationReceiptIds: ['receipt'] },
    hasOpenAppeal: () => false,
  };
  assert.ok(canCloseDecidedCase(context));
  for (const patch of [
    { current: { ...current, appealedDecisionId: 'unrelated' } },
    { current: { ...current, caseRevision: '5' } },
    { status: { ...status, noticeState: 'PENDING' } },
    { hasOpenAppeal: () => true },
    { decision: { ...decision, appealReview: { decisionId: 'original' } } },
    { bundle: { ...bundle, appealPolicies: [{ policyId: 'review', ordinaryAppealAllowed: true }] } },
  ])
    assert.equal(canCloseDecidedCase({ ...context, ...patch }), false);
});

test('closure accepts reordered notice IDs and rejects changed multiplicities', () => {
  const caseId = randomUUID();
  const decisionId = randomUUID();
  const notices = [randomUUID(), randomUUID()].sort();
  const recorded = Object.freeze([...notices].reverse());
  const target = { targetKind: 'PROCEDURE', targetId: caseId };
  const decision = {
    decisionId,
    decisionRevision: '1',
    proposal: {
      expectedCaseRevision: '2',
      noticePolicyId: 'service',
      appealPolicyId: 'review',
      affectedTargets: [target],
      effects: [{ kind: 'MANUAL_OUTCOME_ONLY', target, payload: {} }],
    },
  };
  const status = {
    currentHeadId: decisionId,
    statusRevision: '2',
    effectStatus: 'APPLIED',
    reviewStatus: 'CURRENT',
    pendingTargetIds: [],
    stayedEffectIds: [],
    noticeIds: recorded,
    noticeState: 'RECIPIENTS_CONFIRMED',
  };
  const outbox = { applicationState: 'APPLIED', applicationReceiptIds: [randomUUID()] };
  const records = { decisions: decision, 'decision-status': status, 'decision-outbox': outbox };
  const close = (noticeIds, applicationBarrierId = decisionId) =>
    recordCaseDisposition({
      cmd: {
        operation: 'CloseProcedureCase',
        payload: {
          expectedCaseRevision: '3',
          decisionId,
          closure: 'RESOLVED',
          noticeIds,
          applicationBarrierId,
          reason: 'Both recipients confirmed service.',
        },
      },
      current: {
        caseId,
        lifecycle: 'DECIDED',
        decisionHeadId: decisionId,
        caseRevision: '3',
        admissibility: 'ADMISSIBLE',
      },
      get: (kind) => records[kind],
      bundle: {
        noticePolicies: [{ policyId: 'service', purpose: 'DECISION_SERVICE' }],
        appealPolicies: [{ policyId: 'review', ordinaryAppealAllowed: false }],
      },
      hasOpenAppeal: () => false,
      now: '2026-08-01T10:00:00.000Z',
      personId: randomUUID(),
    });

  assert.throws(() => close([], outbox.applicationReceiptIds[0]), { code: 'CLOSURE_BARRIER_MISMATCH' });
  assert.throws(() => close([notices[0], notices[0]]), { code: 'CLOSURE_NOTICE_MISMATCH' });
  assert.throws(() => close([...notices, notices[1]]), { code: 'CLOSURE_NOTICE_MISMATCH' });
  const closed = close(Object.freeze(notices));
  assert.equal(closed.lifecycle, 'CLOSED');
  assert.deepEqual(closed.closureRecord.noticeIds, recorded);
  assert.deepEqual(closed.closureRecord.applicationReceiptIds, outbox.applicationReceiptIds);
  assert.equal(closed.closureRecord.applicationBarrierId, decisionId);
});

test('a referral must match the registered decision before custody evidence is checked', () => {
  const caseId = randomUUID();
  const decisionId = randomUUID();
  const referralId = randomUUID();
  const authorityName = 'Classification office';
  const scope = { meetId: randomUUID(), coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const evidence = { kind: 'SIGNED_MINUTES', digest: 'sha256:' + 'a'.repeat(64) };
  const checked = [];
  const effect = {
    kind: 'REFERRAL_ONLY',
    target: { targetId: caseId },
    payload: { externalAuthorityName: authorityName, referralId },
  };
  const status = {
    currentHeadId: decisionId,
    reviewStatus: 'CURRENT',
    effectStatus: 'APPLIED',
    pendingTargetIds: [],
    stayedEffectIds: [],
  };
  const records = {
    decisions: { decisionId, proposal: { effects: [effect] } },
    'decision-status': status,
    'decision-outbox': { applicationState: 'APPLIED' },
  };
  const file = (registeredId) =>
    recordCaseDisposition({
      cmd: {
        operation: 'ReferToExternalAuthority',
        commandId: referralId,
        payload: {
          expectedCaseRevision: '7',
          affectedScope: scope,
          authorityName,
          reason: 'Authority requested the local minutes.',
          evidenceRefs: [evidence],
        },
      },
      current: { caseId, decisionHeadId: decisionId, caseRevision: '7', scope },
      get: (kind, id) => {
        if (kind !== 'referral-register') return records[kind];
        assert.equal(id, referralId);
        return { event: { decisionId: registeredId } };
      },
      verify: (ref) => checked.push(ref),
      now: '2026-08-01T10:00:00.000Z',
      personId: randomUUID(),
    });
  assert.throws(() => file(randomUUID()), { code: 'REFERRAL_DESTINATION_MISMATCH' });
  assert.deepEqual(checked, []);
  const result = file(decisionId);
  assert.equal(result.lifecycle, 'REFERRED');
  assert.equal(result.referral.caseRevision, '8');
  assert.deepEqual(checked, [evidence]);
});
