// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { applyReconsideration } from '../src/records/procedures/reconsideration.mjs';

test('further submissions preserve a recorded reopening, but a different head or permit cannot confirm it', () => {
  const decisionId = randomUUID(),
    effectId = randomUUID(),
    receiptId = randomUUID(),
    original = { decisionId: randomUUID(), decisionRevision: '1' };
  const target = { targetId: randomUUID(), expectedRevision: '7' };
  const permission = { decisionId: original.decisionId, permittedScopeDigest: digest('covered records') };
  const basis = {
    authorizationDecisionId: decisionId,
    previousDecisionId: original.decisionId,
    previousDecisionRevision: '1',
    permittedScopeDigest: permission.permittedScopeDigest,
  };
  const source = {
    caseId: target.targetId,
    decisionHeadId: original.decisionId,
    lifecycle: 'ROUTED',
    reconsideration: basis,
    caseRevision: '9',
  };
  const writes = [];
  const confirm = (overrides) =>
    applyReconsideration({
      cmd: {
        payload: { decisionId, decisionRevision: '1', targetSetDigest: digest([target]), receiptIds: [receiptId] },
      },
      current: { decisionHeadId: decisionId, lifecycle: 'DECIDED', admissibility: 'ADMISSIBLE', caseRevision: '3' },
      source: { ...source, ...overrides },
      original,
      decision: {
        decisionId,
        decisionRevision: '1',
        statusAtRecord: 'ISSUED',
        recordOrigin: 'NATIVE_ISSUANCE',
        proposal: {
          expectedCaseRevision: '2',
          effects: [{ target, effectId, payload: permission }],
          affectedTargets: [target],
        },
      },
      status: {
        statusRevision: '1',
        reviewStatus: 'CURRENT',
        currentHeadId: decisionId,
        stayedEffectIds: [],
        pendingTargetIds: [source.caseId],
        effectStatus: 'PENDING',
      },
      outbox: { decisionId, effects: [effectId], reconsiderationReceiptId: receiptId, applicationState: 'PENDING' },
      recordActor() {},
      saveNext(kind, id, value) {
        writes.push({ kind, id, value });
      },
      saveStatus(status, changes) {
        writes.push({ kind: 'decision-status', id: decisionId, value: { ...status, ...changes } });
      },
    });
  for (const changes of [
    { caseRevision: '7' },
    { decisionHeadId: randomUUID() },
    { reconsideration: { ...basis, authorizationDecisionId: randomUUID() } },
  ]) {
    assert.throws(() => confirm(changes), { code: 'APPLICATION_HEAD_STALE' });
  }
  assert.deepEqual(writes, []);
  confirm({});
  assert.deepEqual(writes[0].value.applicationReceiptIds, [receiptId]);
  assert.equal(writes[1].value.effectStatus, 'APPLIED');
  assert.deepEqual(writes[1].value.pendingTargetIds, []);
});
