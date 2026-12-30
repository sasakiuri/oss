// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import test from 'node:test';

import { checkManualReconciliation } from '../src/records/procedures/manual-reconciliation.mjs';

function reconciliation() {
  const issued = '2026-12-01T10:00:00.0001Z';
  const observedAt = '2026-12-01T10:00:00.0002Z';
  const now = '2026-12-01T10:00:00.0003Z';
  const actor = { personId: 'clerk' };
  const decision = { decisionId: 'decision', issuedAt: { recordedAt: issued } };
  const pin = { recipientsKnown: true, requiredRecipients: ['one', 'two'] };
  /** @type {Pick<import('@sasakiuri/saika-protocol/v3').DecisionStatus, 'noticeIds'|'noticeState'>} */
  const status = { noticeIds: ['first', 'second'], noticeState: 'RECIPIENTS_CONFIRMED' };
  const notice = (occurredAt, recipient) => ({
    service: { event: 'RECEIVED' },
    fact: { occurredAt },
    recipientRefs: [recipient],
  });
  const notices = { first: notice(issued, 'one'), second: notice(observedAt, 'two') };
  const reads = [];
  const get = (kind, id) => {
    reads.push([kind, id]);
    return kind === 'decision-notice-policy' ? pin : notices[id];
  };
  /** @type {Pick<import('@sasakiuri/saika-protocol/v3').ApplicationReceipt,'manualReconciliation'|'evidenceRefs'>} */
  const receipt = {
    manualReconciliation: { observedAt, personId: actor.personId, statement: 'Reviewed.' },
    evidenceRefs: [{ kind: 'DOCUMENT', digest: 'sha256:' + 'a'.repeat(64) }],
  };
  const check = () => checkManualReconciliation({ actor, decision, now, status, get }, receipt);
  return { issued, now, receipt, check, reads, notices, pin, status };
}

test('papers request the notice history only when they need proof of service at observation', () => {
  const { check, reads, notices, now } = reconciliation();
  const { observed, served } = check();
  assert.equal(observed, Date.parse(now));
  assert.deepEqual(reads, []);
  assert.equal(served(), true);
  assert.deepEqual(reads, [
    ['decision-notice-policy', 'decision'],
    ['notices', 'first'],
    ['notices', 'second'],
  ]);
  notices.second.fact.occurredAt = now;
  assert.equal(check().served(), false);
  notices.first.recipientRefs.push('two');
  assert.equal(check().served(), true);
});

test('service needs a confirmed status, known recipients and a dated receipt for each', () => {
  const { check, notices, pin, status } = reconciliation();
  pin.recipientsKnown = false;
  assert.equal(check().served(), false);
  pin.recipientsKnown = true;
  status.noticeState = 'PENDING';
  assert.equal(check().served(), false);
  status.noticeState = 'RECIPIENTS_CONFIRMED';
  notices.second.service.event = 'SENT';
  assert.equal(check().served(), false);
  notices.second.service.event = 'RECEIVED';
  notices.second.fact.occurredAt = null;
  assert.equal(check().served(), false);
  notices.second.fact.occurredAt = notices.first.fact.occurredAt;
  delete notices.second.service;
  assert.equal(check().served(), false);
});

test('the observation includes both boundaries at full precision and requires an attestation and evidence', () => {
  const { check, issued, now, receipt, reads } = reconciliation();
  const invalid = { status: 422, code: 'MANUAL_RECONCILIATION_PROOF_REQUIRED' };
  for (const observedAt of [issued, now]) {
    receipt.manualReconciliation.observedAt = observedAt;
    assert.equal(check().observed, Date.parse(observedAt));
  }
  for (const observedAt of ['2026-12-01T10:00:00.00009Z', '2026-12-01T10:00:00.00031Z', 'invalid']) {
    receipt.manualReconciliation.observedAt = observedAt;
    assert.throws(check, invalid);
  }
  receipt.manualReconciliation.observedAt = now;
  receipt.manualReconciliation.statement = ' ';
  assert.throws(check, invalid);
  receipt.manualReconciliation.statement = 'Reviewed.';
  receipt.evidenceRefs = [];
  assert.throws(check, invalid);
  assert.deepEqual(reads, []);
});
