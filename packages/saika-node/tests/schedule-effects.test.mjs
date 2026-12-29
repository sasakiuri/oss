// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { scheduledChanges } from '../src/records/office/scheduled-runs.mjs';

/** @typedef {import('@sasakiuri/saika-protocol/v3').DecisionEffect} Effect */

const caseId = randomUUID();
const owner = { ownerNodeId: randomUUID(), ownerEpoch: '1', expectedRevision: '0' };

/** @returns {Extract<Effect,{kind:'MANUAL_OUTCOME_ONLY'}>} */
function ruling(targetId = caseId) {
  return {
    effectId: randomUUID(),
    kind: 'MANUAL_OUTCOME_ONLY',
    target: { ...owner, targetKind: 'PROCEDURE', targetId },
    payload: { description: 'Record this notice.', evidenceRefs: [], automaticApplication: false },
  };
}

/**
 * @param {Extract<Effect,{kind:'CHANGE_LIFECYCLE'}>['payload']['action']} action
 * @param {string} [runId]
 * @returns {Extract<Effect,{kind:'CHANGE_LIFECYCLE'}>}
 */
function order(action, runId = randomUUID()) {
  return {
    effectId: randomUUID(),
    kind: 'CHANGE_LIFECYCLE',
    target: { ...owner, targetKind: 'RUN', targetId: runId },
    payload: { action, runId, expectedLifecycleEpoch: '0' },
  };
}

test('distinct cancellations keep the submitted order and the original effects', () => {
  const first = order('CANCEL');
  const second = order('CANCEL');
  const effects = [second, ruling(), first];
  const changes = scheduledChanges({ caseId, effects });
  assert.ok(changes);
  assert.equal(changes.length, 2);
  assert.strictEqual(changes[0], second);
  assert.strictEqual(changes[1], first);
  assert.equal(effects.length, 3);
});

test('a postponement may accompany a ruling in either order, with no other run change', () => {
  const delay = order('POSTPONE');
  const paper = ruling();
  for (const effects of [[delay], [paper, delay], [delay, paper]]) {
    assert.deepEqual(scheduledChanges({ caseId, effects }), [delay]);
  }
  for (const second of [order('POSTPONE'), order('CANCEL')]) {
    assert.equal(scheduledChanges({ caseId, effects: [delay, second] }), null);
    assert.equal(scheduledChanges({ caseId, effects: [second, delay] }), null);
  }
});

test('the whole order fails for a repeated run, a different case or an inconsistent target', () => {
  const cancel = order('CANCEL');
  const mismatched = order('CANCEL');
  mismatched.target.targetId = randomUUID();
  const otherKind = order('CANCEL');
  otherKind.target.targetKind = 'PROCEDURE';
  for (const other of [
    ruling(randomUUID()),
    order('CANCEL', cancel.payload.runId),
    order('ABANDON'),
    order('CONFIRM_CONTINUATION'),
    mismatched,
    otherKind,
  ])
    assert.equal(scheduledChanges({ caseId, effects: [cancel, other] }), null);
  assert.equal(scheduledChanges({ caseId, effects: [ruling()] }), null);
});
