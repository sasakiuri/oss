// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import { routedCaseActions } from '../src/records/procedures/case-desk-actions.mjs';

function desk(...mandates) {
  return {
    current: { lifecycle: 'DECIDED', caseRevision: '4', decisionHeadId: 'ruling' },
    status: {
      currentHeadId: 'ruling',
      effectStatus: 'APPLIED',
      reviewStatus: 'CURRENT',
      pendingTargetIds: [],
      stayedEffectIds: [],
      noticeIds: ['notice'],
    },
    can: (operation) => mandates.includes(operation),
    readDecision: () => assert.fail('unexpected decision read'),
    readOutbox: () => assert.fail('unexpected outbox read'),
    hasOpenAppeal: () => assert.fail('unexpected appeal lookup'),
  };
}

test('a reader with a link mandate alone sees no entry or closure details', () => {
  const input = desk('LinkCases');
  assert.deepEqual(routedCaseActions(input), { canLink: true });
  input.status.effectStatus = 'PARTIALLY_APPLIED';
  assert.deepEqual(routedCaseActions(input), { canLink: false });
});

for (const mandate of ['ConfirmDecisionApplication', 'IssueDecision']) {
  test(`${mandate} checks only applied receipts and retains the original entry order`, () => {
    const input = desk(mandate);
    input.status.pendingTargetIds = ['unfiled'];
    const checked = [];
    const receipt = { status: 'APPLIED', resultRevisionId: 'revision', submissionId: 'version' };
    const result = routedCaseActions({
      ...input,
      readOutbox: () => ({
        entryInputs: ['third', 'missing', 'pending', 'second', 'first'].map((entryId) => ({
          entryId,
          effectId: 'effect-' + entryId,
        })),
        entryReceipts: {
          'effect-third': receipt,
          'effect-pending': { status: 'PENDING' },
          'effect-second': receipt,
          'effect-first': receipt,
        },
      }),
      venueResults: {
        matchesEntry({ entryId }, revision, submission) {
          checked.push([entryId, revision, submission]);
          return entryId === 'second';
        },
      },
    });
    assert.deepEqual(
      checked,
      ['third', 'second', 'first'].map((id) => [id, 'revision', 'version']),
    );
    assert.deepEqual(result.entryApplicationReview, {
      pendingEntryIds: ['unfiled'],
      changedEntryIds: ['third', 'first'],
    });
  });
}

test('an appeal, a stay and a pending review each prevent reading a referral destination', () => {
  const input = desk('ReferToExternalAuthority');
  assert.equal(routedCaseActions({ ...input, appeal: {} }).referralAuthorities, undefined);
  input.status.stayedEffectIds = ['effect'];
  assert.deepEqual(routedCaseActions(input).referralAuthorities, []);
  input.status.stayedEffectIds = [];
  input.status.reviewStatus = 'UNDER_APPEAL';
  assert.deepEqual(routedCaseActions(input).referralAuthorities, []);
});

test('a direct referral needs an external policy without consultation and a listed destination', () => {
  const input = desk('ReferToExternalAuthority');
  input.current.decisionHeadId = null;
  input.status = null;
  const policy = { method: 'EXTERNAL_RECORD_ONLY', requiredConsultationRoles: [] };
  const actions = () => routedCaseActions({ ...input, policy });
  assert.deepEqual(actions().referralAuthorities, []);
  policy.referralAuthorities = ['Records office'];
  assert.deepEqual(actions().referralAuthorities, ['Records office']);
  policy.requiredConsultationRoles = ['JURY'];
  assert.deepEqual(actions().referralAuthorities, []);
});

test('a referral without a decision cannot be closed after admissibility was settled', () => {
  const input = desk('CloseProcedureCase');
  input.current = {
    lifecycle: 'REFERRED',
    caseRevision: '2',
    referral: { caseRevision: '2' },
    admissibility: 'ADMISSIBLE',
  };
  input.status = null;
  input.policy = { method: 'EXTERNAL_RECORD_ONLY' };
  assert.deepEqual(routedCaseActions(input), { canLink: false });
  input.current.admissibility = 'UNDECIDED';
  assert.deepEqual(routedCaseActions(input), { canLink: false, canCloseHandover: true, canCloseAfterReferral: true });
});

test('handover requires the referred revision and one confirmed application receipt', () => {
  const input = desk('CloseProcedureCase');
  input.current.lifecycle = 'REFERRED';
  input.current.referral = { caseRevision: '3' };
  assert.equal(routedCaseActions(input).canCloseHandover, undefined);
  input.current.referral.caseRevision = '4';
  const outbox = { applicationState: 'APPLIED', applicationReceiptIds: ['one', 'two'] };
  input.readOutbox = () => outbox;
  assert.equal(routedCaseActions(input).canCloseHandover, undefined);
  outbox.applicationReceiptIds = ['one'];
  const actions = routedCaseActions({
    ...input,
    decision: { proposal: {} },
    bundle: { appealPolicies: [], noticePolicies: [] },
  });
  assert.deepEqual(actions, {
    canLink: false,
    canCloseHandover: true,
    canCloseAfterReferral: false,
    noticeIds: ['notice'],
    applicationBarrierId: 'one',
  });
});
