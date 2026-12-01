// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { officialGrantTerms } from '../src/auth.mjs';
import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { setup, sample } from './support/deliberation.mjs';

function issued(t) {
  const f = setup(t);
  const { ownerNodeId, ownerEpoch } = f.store;
  f.db.exec(
    'CREATE TABLE procedure_owner(singleton INTEGER PRIMARY KEY,node TEXT NOT NULL,epoch TEXT NOT NULL) STRICT',
  );
  f.db.prepare('INSERT INTO procedure_owner VALUES(1,?,?)').run(ownerNodeId, ownerEpoch);
  const appeal = f.store.resolvePolicy(f.workspace, f.scope.meetId, f.policy.policyId).bundle.appealPolicies[0];
  appeal.automaticStay = 'NONE';
  const v = f.open(),
    votes = [v.vote(f.officials[0], 'YES'), v.vote(f.officials[1], 'YES')];
  const decision = v.issue(v.close(2), votes);
  const actor = { ...f.officials[2], referralOwner: { nodeId: ownerNodeId, epoch: ownerEpoch } };
  f.register({
    ...f.appointments[2],
    generation: String(BigInt(f.appointments[2].generation) + 1n),
    eligibleFunctions: ['RecordDecisionApplication', 'ConfirmDecisionApplication'],
  });
  const p = decision.proposal;
  const receipt = {
    decisionId: decision.decisionId,
    decisionRevision: decision.decisionRevision,
    proposalDigest: p.proposalDigest,
    targetSetDigest: digest(p.affectedTargets),
    effectId: p.effects[0].effectId,
    targetId: f.caseId,
    ownerNodeId,
    ownerEpoch,
    applicationRevision: '1',
    resultingRevision: String(BigInt(p.affectedTargets[0].expectedRevision) + 2n),
    status: 'APPLIED',
    evidenceRefs: [],
  };
  const record = (r = receipt, a = actor) => f.apply('RecordDecisionApplication', { receipt: r }, a);
  const confirm = (ids, extra = {}) =>
    f.apply(
      'ConfirmDecisionApplication',
      {
        decisionId: decision.decisionId,
        decisionRevision: '1',
        targetSetDigest: receipt.targetSetDigest,
        receiptIds: ids,
        ...extra,
      },
      actor,
    );
  const status = () => f.store.get(f.workspace, actor, 'decision-status', decision.decisionId);
  const newEvidence = () => {
    const current = f.entries.getCase(f.workspace, f.clerk, f.caseId);
    const cmd = {
      operation: 'RecordPartySubmission',
      commandId: randomUUID(),
      payload: { ...sample('RecordPartySubmission'), caseId: f.caseId, expectedCaseRevision: current.caseRevision },
    };
    f.entries.append(f.workspace, f.clerk, cmd, Buffer.from(JSON.stringify(cmd)));
  };
  return { f, v, decision, actor, receipt, record, confirm, status, newEvidence, appeal };
}

test('only the enrolled local owner records the issued referral and confirmation checks its actual case ledger head', (t) => {
  const { f, v, decision, actor, receipt, record, confirm, status } = issued(t);
  assert.equal(status().effectStatus, 'PENDING');
  assert.throws(() => confirm([]), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
  const actorWithoutOwner = { ...actor };
  delete actorWithoutOwner.referralOwner;
  assert.throws(() => record(receipt, actorWithoutOwner), { code: 'TARGET_OWNER_MANDATE_REQUIRED' });
  assert.throws(() => record(receipt, { ...actor, referralOwner: { ...actor.referralOwner, epoch: randomUUID() } }), {
    code: 'TARGET_OWNER_MANDATE_REQUIRED',
  });
  assert.throws(() => record(receipt, { ...actor, caseIds: [] }), { code: 'NOT_FOUND' });
  assert.throws(() => record(receipt, { ...f.officials[0], referralOwner: actor.referralOwner }), {
    code: 'MANDATE_REQUIRED',
  });
  for (const changed of [
    { decisionRevision: '2' },
    { proposalDigest: digest('old') },
    { targetSetDigest: digest('other') },
    { effectId: randomUUID() },
    { targetId: randomUUID() },
    { ownerEpoch: randomUUID() },
    { resultingRevision: '1' },
    { applicationRevision: '2' },
    { status: 'STORED' },
    { evidenceRefs: [{ kind: 'DOCUMENT', digest: digest('missing') }] },
  ])
    assert.throws(() => record({ ...receipt, ...changed }));
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM procedure_records WHERE kind='referral-register'").get().n, 0);
  // Retiring the original voters after lawful issuance does not invalidate the decision.
  for (const a of f.appointments.slice(0, 2))
    f.register({ ...a, generation: String(BigInt(a.generation) + 1n), endedAt: '2000-01-01T00:00:00Z' });
  const ref = record();
  assert.deepEqual(f.store.get(f.workspace, actor, 'application-receipts', ref.id), receipt);
  assert.equal(status().effectStatus, 'PENDING');
  assert.deepEqual(record(), ref);
  assert.throws(() => confirm([ref.id, ref.id]), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
  assert.throws(() => confirm([ref.id], { decisionRevision: '8' }), { code: 'DECISION_NOT_CURRENT' });
  assert.equal(confirm([ref.id]).id, decision.decisionId);
  assert.deepEqual(status().pendingTargetIds, []);
  assert.equal(status().effectStatus, 'APPLIED');
  assert.deepEqual(status().noticeIds, []);
  assert.equal(confirm([ref.id]).id, decision.decisionId);
  const entry = JSON.parse(
    f.db.prepare("SELECT record FROM procedure_records WHERE kind='referral-register'").get().record,
  );
  assert.equal(entry.event.externalAuthorityName, v.p.effects[0].payload.externalAuthorityName);
  assert.equal(entry.event.referralId, v.p.effects[0].payload.referralId);
  assert.equal(entry.appliedByPersonId, actor.personId);
  assert.equal(entry.caseRevision, f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision);
  assert.deepEqual(f.store.list(f.workspace, { ...actor, caseIds: [] }, 'application-receipts', null, 10), []);
});

test('new evidence, a scoped automatic stay or a changed target owner prevents application or confirmation', (t) => {
  const a = issued(t);
  a.appeal.automaticStay = 'RULE_DEFINED_SCOPE';
  assert.throws(() => a.record(), { code: 'AUTOMATIC_STAY_REVIEW_REQUIRED' });
  a.appeal.automaticStay = 'NONE';
  a.f.db.prepare('UPDATE procedure_owner SET epoch=?').run(randomUUID());
  assert.throws(() => a.record(), { code: 'TARGET_OWNER_STALE' });
  const b = issued(t);
  b.newEvidence();
  assert.throws(() => b.record(), { code: 'TARGET_REVISION_STALE' });
  const c = issued(t);
  const ref = c.record();
  c.newEvidence();
  assert.throws(() => c.confirm([ref.id]), { code: 'APPLICATION_HEAD_STALE' });
  assert.equal(c.status().effectStatus, 'PENDING');
  const d = issued(t);
  const current = d.status();
  d.f.db
    .prepare('INSERT INTO procedure_records VALUES (?,?,?,?,?,?,?,?)')
    .run(
      d.f.workspace,
      d.f.caseId,
      'decision-status',
      d.decision.decisionId,
      2,
      d.actor.personId,
      new Date().toISOString(),
      JSON.stringify({ ...current, statusRevision: '2', stayedEffectIds: [d.receipt.effectId] }),
    );
  assert.throws(() => d.record(), { code: 'DECISION_NOT_CURRENT' });
});

test('a referral owner binding belongs to the individually enrolled case grant', () => {
  const grant = { permission: 'procedure-official', personId: randomUUID(), caseIds: [randomUUID()] };
  const referralOwner = { nodeId: randomUUID(), epoch: randomUUID() };
  assert.equal(officialGrantTerms(grant).referralOwner, undefined);
  assert.deepEqual(officialGrantTerms({ ...grant, referralOwner }).referralOwner, referralOwner);
  assert.throws(() => officialGrantTerms({ ...grant, referralOwner: { epoch: referralOwner.epoch } }));
  assert.deepEqual(officialGrantTerms({ ...grant, permission: 'authority-registrar', referralOwner }), {});
});

test('a failed receipt insertion rolls back the local referral and case update together', (t) => {
  const { f, receipt, record, status } = issued(t);
  const before = f.entries.getCase(f.workspace, f.clerk, f.caseId);
  f.db.exec(
    "CREATE TEMP TRIGGER fail_referral_receipt BEFORE INSERT ON procedure_records WHEN NEW.kind='application-receipts' BEGIN SELECT RAISE(ABORT,'test storage interruption'); END",
  );
  assert.throws(() => record(), /test storage interruption/);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM procedure_records WHERE kind='referral-register'").get().n, 0);
  assert.deepEqual(f.entries.getCase(f.workspace, f.clerk, f.caseId), before);
  assert.equal(status().effectStatus, 'PENDING');
  f.db.exec('DROP TRIGGER fail_referral_receipt');
  record();
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision, receipt.resultingRevision);
});
