// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';

import { grantTerms } from '../src/app/auth.mjs';
import { officialGrantTerms } from '../src/app/roles.mjs';
import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';

import { fixtureTime, setup, sample } from './support/deliberation.mjs';
import { alterRecord } from './support/procedure-office.mjs';

function issued(t, { manual = false } = {}) {
  const f = setup(t, manual ? { permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'] } : {}, {
    policy: { recipientSources: ['REPORTER'] },
  });
  const { ownerNodeId, ownerEpoch } = f.store;
  f.db.exec(
    'CREATE TABLE procedure_owner(singleton INTEGER PRIMARY KEY,node TEXT NOT NULL,epoch TEXT NOT NULL) STRICT',
  );
  f.db.prepare('INSERT INTO procedure_owner VALUES(1,?,?)').run(ownerNodeId, ownerEpoch);
  const appeal = f.store.resolvePolicy(f.workspace, f.scope.meetId, f.policy.policyId).bundle.appealPolicies[0];
  appeal.automaticStay = 'NONE';
  const v = f.open(
      manual
        ? (proposal) => {
            proposal.effects = ['Countersign the revised minutes', 'File the signed addendum'].map((description) => ({
              effectId: randomUUID(),
              target: proposal.affectedTargets[0],
              kind: 'MANUAL_OUTCOME_ONLY',
              payload: { description, automaticApplication: false, evidenceRefs: [f.evidence] },
            }));
          }
        : undefined,
    ),
    votes = [v.vote(f.officials[0], 'YES'), v.vote(f.officials[1], 'YES')];
  const decision = v.issue(v.close(2), votes);
  const actor = {
    ...f.officials[2],
    [manual ? 'manualOutcomeOwner' : 'referralOwner']: { nodeId: ownerNodeId, epoch: ownerEpoch },
  };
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
    resultingRevision: String(BigInt(p.affectedTargets[0].expectedRevision) + (manual ? 1n : 2n)),
    status: 'APPLIED',
    evidenceRefs: manual ? [f.evidence] : [],
    ...(manual && {
      manualReconciliation: {
        personId: actor.personId,
        observedAt: new Date(fixtureTime).toISOString(),
        statement: 'I checked the signed copy against the approved minutes.',
      },
    }),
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
  assert.deepEqual(grantTerms({ ...grant, permission: 'authority-registrar', referralOwner }), {});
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

test('manual outcomes retain their restrictions until the designated owner attests to every effect on the same case head', (t) => {
  const { f, decision, actor, receipt, record, confirm, status } = issued(t, { manual: true });
  const before = f.entries.getCase(f.workspace, f.clerk, f.caseId);
  const desk = () => f.store.caseDesk(f.workspace, actor, f.caseId).deskActions;
  assert.equal(desk().decisionEffectStatus, 'MANUAL_RECONCILIATION_REQUIRED');
  const { manualOutcomeOwner, ...ordinary } = actor;
  assert.throws(() => record(receipt, { ...ordinary, referralOwner: manualOutcomeOwner }), {
    code: 'TARGET_OWNER_MANDATE_REQUIRED',
  });
  for (const change of [
    { manualReconciliation: undefined },
    { manualReconciliation: { ...receipt.manualReconciliation, observedAt: '2026-12-01T00:00:00.0001Z' } },
    { evidenceRefs: [] },
    { status: 'STORED' },
    { manualReconciliation: { ...receipt.manualReconciliation, personId: randomUUID() } },
    {
      manualReconciliation: { ...receipt.manualReconciliation, observedAt: new Date(fixtureTime + 1000).toISOString() },
    },
    { evidenceRefs: [{ kind: 'DOCUMENT', digest: digest('unavailable') }] },
    { resultingRevision: String(BigInt(before.caseRevision) + 1n) },
    { proposalDigest: digest('stale') },
  ])
    assert.throws(() => record({ ...receipt, ...change }));
  assert.throws(() => confirm([]), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
  const first = record();
  assert.deepEqual(record(), first);
  assert.deepEqual(f.store.get(f.workspace, actor, 'application-receipts', first.id), receipt);
  assert.throws(
    () =>
      record({
        ...receipt,
        manualReconciliation: { ...receipt.manualReconciliation, statement: 'Different conclusion.' },
      }),
    { code: 'APPLICATION_RECEIPT_CONFLICT' },
  );
  assert.throws(() => confirm([first.id]), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
  const second = record({ ...receipt, effectId: decision.proposal.effects[1].effectId });
  assert.throws(() => confirm([first.id, first.id]), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
  assert.equal(status().effectStatus, 'MANUAL_RECONCILIATION_REQUIRED');
  assert.deepEqual(status().pendingTargetIds, [f.caseId]);
  assert.equal(confirm([second.id, first.id]).id, decision.decisionId);
  assert.deepEqual(confirm([first.id, second.id]), confirm([second.id, first.id]));
  assert.equal(desk().decisionEffectStatus, 'APPLIED');
  assert.deepEqual(status().pendingTargetIds, []);
  assert.equal(status().noticeState, 'PENDING');
  assert.deepEqual(f.entries.getCase(f.workspace, f.clerk, f.caseId), before);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM procedure_records WHERE kind='referral-register'").get().n, 0);
});
test('manual delivery reports retain their revisions and cannot discharge an unapplied effect', (t) => {
  const { decision, receipt, record, confirm, status } = issued(t, { manual: true });
  const { manualReconciliation: _manualReconciliation, ...base } = receipt;
  const second = record({ ...receipt, effectId: decision.proposal.effects[1].effectId });
  let revision = 0;
  for (const state of ['UNKNOWN', 'RECEIVED', 'STORED', 'REJECTED', 'NOT_APPLICABLE']) {
    const report = { ...base, status: state, resultingRevision: null, applicationRevision: String(++revision) };
    assert.throws(() => record({ ...report, applicationRevision: String(revision + 1) }), {
      code: 'APPLICATION_REVISION_STALE',
    });
    const ref = record(report);
    assert.deepEqual(record(report), ref);
    assert.throws(() => record({ ...report, evidenceRefs: [] }), { code: 'APPLICATION_RECEIPT_CONFLICT' });
    assert.throws(() => confirm([ref.id, second.id]), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
    assert.equal(status().effectStatus, 'MANUAL_RECONCILIATION_REQUIRED');
  }
  const applied = record({ ...receipt, applicationRevision: String(++revision) });
  assert.throws(
    () => record({ ...base, status: 'UNKNOWN', resultingRevision: null, applicationRevision: String(revision + 1) }),
    { code: 'APPLICATION_REVISION_STALE' },
  );
  confirm([second.id, applied.id]);
  assert.equal(status().effectStatus, 'APPLIED');
});
test('manual reconciliation remains pending when the case changes after attestation', (t) => {
  const { decision, receipt, record, confirm, newEvidence, status } = issued(t, { manual: true });
  const ids = decision.proposal.effects.map(({ effectId }) => record({ ...receipt, effectId }).id);
  newEvidence();
  assert.throws(() => confirm(ids), { code: 'APPLICATION_HEAD_STALE' });
  assert.equal(status().effectStatus, 'MANUAL_RECONCILIATION_REQUIRED');
});
test('a classification referral cannot turn a local opinion into a class decision', (t) => {
  const f = setup(
    t,
    { permittedEffectKinds: ['REFERRAL_ONLY', 'MANUAL_OUTCOME_ONLY'] },
    { receipt: { caseKind: 'CLASSIFICATION_REFERRAL' } },
  );
  f.route();
  const cut = f.freeze();
  assert.throws(
    () =>
      f.proposal(cut, (proposal) => {
        proposal.effects[0] = {
          ...proposal.effects[0],
          kind: 'MANUAL_OUTCOME_ONLY',
          payload: {
            description: 'Assign a class from an unverified local assessment.',
            automaticApplication: false,
            evidenceRefs: [f.evidence],
          },
        };
      }),
    { code: 'EXTERNAL_CLASSIFICATION_REQUIRED' },
  );
  const referral = f.proposal(cut);
  assert.equal(referral.effects[0].kind, 'REFERRAL_ONLY');
  const receipt = f.entries.getCase(f.workspace, f.clerk, f.caseId);
  assert.equal(receipt.decisionHeadId, null);
  assert.equal(receipt.caseKind, 'CLASSIFICATION_REFERRAL');
});

test('a manual proposal requires an adopted effect, a description and accessible source evidence', (t) => {
  for (const withPolicy of [true, false]) {
    const f = setup(t, withPolicy ? { permittedEffectKinds: ['MANUAL_OUTCOME_ONLY'] } : {});
    f.route();
    const cut = f.freeze();
    const propose = (payload) =>
      f.proposal(cut, (p) => {
        p.effects[0] = {
          ...p.effects[0],
          kind: 'MANUAL_OUTCOME_ONLY',
          payload: {
            description: 'Record paper addendum',
            automaticApplication: false,
            evidenceRefs: [f.evidence],
            ...payload,
          },
        };
      });
    if (!withPolicy) {
      assert.throws(() => propose({}), { code: 'EFFECT_UNAVAILABLE' });
      continue;
    }
    for (const payload of [
      { automaticApplication: true },
      { description: ' ' },
      { evidenceRefs: [] },
      { evidenceRefs: [{ kind: 'DOCUMENT', digest: digest('absent') }] },
    ])
      assert.throws(() => propose(payload));
    assert.equal(propose({}).effects[0].payload.automaticApplication, false);
  }
});

test('manual closure rechecks newly filed appeals and late material even after confirmed service', (t) => {
  for (const change of ['appeal', 'submission', 'appealWindow', 'noticeWindow', 'informationalNotice']) {
    const { f, decision, receipt, record, confirm, newEvidence, appeal } = issued(t, { manual: true });
    const officials = f.officials[0];
    const { bundle } = f.store.resolvePolicy(f.workspace, f.scope.meetId, f.policy.policyId);
    appeal.ordinaryAppealAllowed = false;
    const ids = decision.proposal.effects.map(({ effectId }) => record({ ...receipt, effectId }).id);
    confirm(ids);
    const appointment = {
      ...f.appointments[0],
      generation: '1',
      eligibleFunctions: ['IssueDecision', 'CloseProcedureCase', 'RecordDecisionNotice'],
    };
    f.register(appointment);
    const observed = new Date(fixtureTime).toISOString();
    const notice = {
      noticeId: randomUUID(),
      caseId: f.caseId,
      decisionId: decision.decisionId,
      publicationId: null,
      publicationPurpose: null,
      recipientRefs: [f.receipt.reportedByRef],
      channel: 'PERSONAL_DELIVERY',
      purpose: 'DECISION_SERVICE',
      legalTriggerPolicyId: null,
      servedContentDigest: digest(decision),
      fact: {
        occurredAt: observed,
        recordedAt: observed,
        uncertaintyMs: null,
        basis: 'DOCUMENT',
        evidenceRefs: [f.evidence],
      },
      service: {
        event: 'RECEIVED',
        decisionRevision: decision.decisionRevision,
        decisionDigest: digest(decision),
        recordingAppointmentId: appointment.appointmentId,
        appointmentGeneration: appointment.generation,
        sourceNoticeId: null,
        receivedByRef: f.receipt.reportedByRef,
        copyVerificationRefs: [],
      },
    };
    f.apply('RecordDecisionNotice', { notice }, officials);
    const desk = () => f.store.caseDesk(f.workspace, officials, f.caseId);
    const initial = desk();
    assert.equal(initial.deskActions.canCloseResolved, true);
    if (change === 'appeal')
      f.cases.receive(f.workspace, f.clerk, {
        ...f.receipt,
        caseId: randomUUID(),
        caseKind: 'APPEAL',
        appealedDecisionId: decision.decisionId,
      });
    if (change === 'submission') newEvidence();
    if (change === 'appealWindow') appeal.ordinaryAppealAllowed = true;
    if (change === 'informationalNotice') bundle.noticePolicies[0].purpose = 'INFORMATION';
    if (change === 'noticeWindow') {
      const deadlineId = randomUUID();
      bundle.noticePolicies[0].deadlinePolicyId = deadlineId;
      bundle.deadlinePolicies.push({ policyId: deadlineId, trigger: 'NOT_APPLICABLE' });
      assert.equal(desk().deskActions.canCloseResolved, true);
      bundle.deadlinePolicies[0].trigger = 'PERSONAL_NOTICE';
    }
    const current = desk();
    assert.equal(current.deskActions.canCloseResolved, undefined, change);
    assert.throws(
      () =>
        f.apply(
          'CloseProcedureCase',
          {
            caseId: f.caseId,
            expectedCaseRevision: current.caseRevision,
            closure: 'RESOLVED',
            reason: 'Review completed.',
            decisionId: decision.decisionId,
            applicationBarrierId: initial.deskActions.applicationBarrierId,
            noticeIds: initial.deskActions.noticeIds,
          },
          officials,
        ),
      { code: 'CLOSURE_OBLIGATIONS_PENDING' },
    );
    assert.equal(desk().lifecycle, 'DECIDED');
  }
});

test('a stay on one filed office effect preserves independent acknowledgements and holds joint confirmation', (t) => {
  const { f, decision, actor, receipt, record, confirm, status } = issued(t, { manual: true });
  const [minutes, addendum] = decision.proposal.effects;
  const restoreStatus = (stayedEffectIds) => {
    const previous = status(),
      version = String(BigInt(previous.statusRevision) + 1n);
    f.db
      .prepare('INSERT INTO procedure_records VALUES (?,?,?,?,?,?,?,?)')
      .run(
        f.workspace,
        f.caseId,
        'decision-status',
        decision.decisionId,
        version,
        actor.personId,
        new Date(fixtureTime).toISOString(),
        JSON.stringify({ ...previous, statusRevision: version, stayedEffectIds }),
      );
  };
  restoreStatus([minutes.effectId]);
  const filed = record({ ...receipt, effectId: addendum.effectId });
  assert.equal(f.store.get(f.workspace, actor, 'application-receipts', filed.id).effectId, addendum.effectId);
  assert.throws(() => record(), { code: 'DECISION_EFFECT_STAYED' });
  assert.throws(() => confirm([filed.id]), { code: 'DECISION_EFFECT_STAYED' });
  restoreStatus([]);
  const other = record();
  confirm([filed.id, other.id]);
  assert.equal(status().effectStatus, 'APPLIED');
});

/** Stores a changed copy of a procedure record of the fixture as its latest version (see alterRecord). */
const alter = (f, kind, id, change) => alterRecord(f.db, f.workspace, kind, id, change);
/** Sets the epoch the ledger records for its procedure owner; another epoch than the store's makes the owner stale. */
const ownEpoch = (f, epoch) => f.db.prepare('UPDATE procedure_owner SET epoch=?').run(epoch);

test('a manual outcome application meets the shared checks in a fixed order before its own', (t) => {
  const { f, decision, actor, receipt, record, newEvidence } = issued(t, { manual: true });
  const { decisionId } = decision;
  const [first] = decision.proposal.effects;
  const { manualOutcomeOwner: _owner, ...unbound } = actor;
  const confirm = (who, targetSetDigest) =>
    f.apply('ConfirmDecisionApplication', { decisionId, decisionRevision: '1', targetSetDigest, receiptIds: [] }, who);
  // A request that fails every check at once is refused by the first; each step removes the fault of the check that
  // refused it. Stored records are changed (as later versions) to reach the checks on them: a stay of the reported
  // effect, an outbox that names an exhibition clock and entry inputs but only one of the effects, and later a
  // changed proposal. The procedure owner changes epoch, the official has no owner binding (the store is called
  // directly; a Node offers RecordDecisionApplication only with some binding), the receipt names another target set,
  // and new evidence moves the case past the issued revision.
  newEvidence();
  const unstay = alter(f, 'decision-status', decisionId, (status) => ({
    ...status,
    stayedEffectIds: [first.effectId],
  }));
  const outbox = (changes) =>
    alter(f, 'decision-outbox', decisionId, ({ exhibitionClockPapers: _clock, entryInputs: _entries, ...value }) => ({
      ...value,
      effects: [first.effectId],
      ...changes,
    }));
  const restoreOutbox = outbox({ exhibitionClockPapers: {}, entryInputs: [] });
  ownEpoch(f, randomUUID());
  const faulty = { ...receipt, targetSetDigest: digest('other targets') };
  assert.throws(() => record({ ...faulty, decisionRevision: '2' }, unbound), { code: 'DECISION_NOT_CURRENT' });
  assert.throws(() => record(faulty, unbound), { code: 'DECISION_EFFECT_STAYED' });
  unstay();
  // An outbox with exhibition clock papers goes to the exhibition clock, which this Node does not have.
  assert.throws(() => record(faulty, unbound), { code: 'EXHIBITION_CLOCK_OWNER_REQUIRED' });
  // An outbox with entry inputs goes to the entry application, which refuses a manual outcome; the shared path
  // would refuse this outbox as a mismatch (below).
  outbox({ entryInputs: [] });
  assert.throws(() => record(faulty, unbound), { code: 'EFFECT_UNAVAILABLE' });
  // The shared path checks the stored proposal against its digest before the outbox.
  outbox({});
  const restoreDecision = alter(f, 'decisions', decisionId, (value) => ({
    ...value,
    proposal: { ...value.proposal, findings: 'A finding added after issuance.' },
  }));
  assert.throws(() => record(faulty, unbound), { code: 'EFFECT_UNAVAILABLE' });
  restoreDecision();
  assert.throws(() => record(faulty, unbound), { code: 'APPLICATION_OUTBOX_MISMATCH' });
  assert.throws(() => confirm(unbound, faulty.targetSetDigest), { code: 'APPLICATION_OUTBOX_MISMATCH' });
  restoreOutbox();
  assert.throws(() => record(faulty, unbound), { code: 'TARGET_OWNER_STALE' });
  assert.throws(() => confirm(unbound, faulty.targetSetDigest), { code: 'TARGET_OWNER_STALE' });
  ownEpoch(f, f.store.ownerEpoch);
  assert.throws(() => record(faulty, unbound), { status: 403, code: 'TARGET_OWNER_MANDATE_REQUIRED' });
  // A confirmation is not checked against the owner binding.
  assert.throws(() => confirm(unbound, faulty.targetSetDigest), { code: 'TARGET_SET_MISMATCH' });
  assert.throws(() => record(faulty), { code: 'TARGET_SET_MISMATCH' });
  // The manual outcome's own checks start with the case head, before the receipt's effect.
  assert.throws(() => record({ ...receipt, effectId: randomUUID() }), { code: 'TARGET_REVISION_STALE' });
  assert.throws(() => confirm(actor, receipt.targetSetDigest), { code: 'APPLICATION_HEAD_STALE' });
});

test('a manual outcome confirmation checks the receipt set, then the confirmed status, on the issued case head', (t) => {
  const { f, decision, receipt, record, confirm, newEvidence } = issued(t, { manual: true });
  const ids = decision.proposal.effects.map(({ effectId }) => record({ ...receipt, effectId }).id);
  // The decision status is changed to reach the last check of the confirmation.
  alter(f, 'decision-status', decision.decisionId, (status) => ({ ...status, effectStatus: 'PENDING' }));
  assert.throws(() => confirm(ids.slice(1)), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
  assert.throws(() => confirm(ids), { code: 'APPLICATION_STATUS_STALE' });
  newEvidence();
  assert.throws(() => confirm(ids), { code: 'APPLICATION_HEAD_STALE' });
});

test('a referral application meets the shared checks in the same order before the register checks', (t) => {
  const { f, decision, actor, receipt, record, newEvidence } = issued(t);
  const { decisionId } = decision;
  const { referralOwner: _owner, ...unbound } = actor;
  const confirm = (who, targetSetDigest) =>
    f.apply('ConfirmDecisionApplication', { decisionId, decisionRevision: '1', targetSetDigest, receiptIds: [] }, who);
  // As for a manual outcome, each step removes the fault of the check that refused the request. The stored proposal
  // and outbox are changed (as later versions) to reach the checks on them.
  newEvidence();
  const restoreDecision = alter(f, 'decisions', decisionId, (value) => ({
    ...value,
    proposal: { ...value.proposal, findings: 'A finding added after issuance.' },
  }));
  const restoreOutbox = alter(f, 'decision-outbox', decisionId, (value) => ({ ...value, effects: [] }));
  ownEpoch(f, randomUUID());
  const faulty = { ...receipt, targetSetDigest: digest('other targets'), status: 'STORED' };
  assert.throws(() => record(faulty, unbound), { code: 'EFFECT_UNAVAILABLE' });
  restoreDecision();
  assert.throws(() => record(faulty, unbound), { code: 'APPLICATION_OUTBOX_MISMATCH' });
  // A sealed proposal with two referrals and its outbox reach the owner check, then the kinds the shared path applies.
  const [referral] = decision.proposal.effects;
  const again = { ...referral, effectId: randomUUID(), payload: { ...referral.payload, referralId: randomUUID() } };
  const { proposalDigest: _digest, ...body } = decision.proposal;
  const twice = { ...body, effects: [referral, again] };
  alter(f, 'decisions', decisionId, (value) => ({ ...value, proposal: { ...twice, proposalDigest: digest(twice) } }));
  alter(f, 'decision-outbox', decisionId, (value) => ({ ...value, effects: [referral.effectId, again.effectId] }));
  assert.throws(() => record(faulty, unbound), { code: 'TARGET_OWNER_STALE' });
  ownEpoch(f, f.store.ownerEpoch);
  assert.throws(() => record(faulty, unbound), { code: 'EFFECT_UNAVAILABLE' });
  restoreDecision();
  restoreOutbox();
  assert.throws(() => record(faulty, unbound), { status: 403, code: 'TARGET_OWNER_MANDATE_REQUIRED' });
  assert.throws(() => confirm(unbound, faulty.targetSetDigest), { code: 'TARGET_SET_MISMATCH' });
  assert.throws(() => record(faulty), { code: 'TARGET_SET_MISMATCH' });
  // The register then requires an applied report, the exact receipt and the issued case head, in that order.
  const reported = { ...receipt, status: 'STORED' };
  assert.throws(() => record(reported), { status: 422, code: 'APPLICATION_STATUS_UNAVAILABLE' });
  assert.throws(() => record({ ...receipt, resultingRevision: '1' }), { code: 'APPLICATION_RECEIPT_MISMATCH' });
  assert.throws(() => record(), { code: 'TARGET_REVISION_STALE' });
});

test('a recorded referral is checked against its register entry first, and confirmed on the current status', (t) => {
  const { f, decision, receipt, record, confirm, newEvidence } = issued(t);
  const applied = record();
  // The register entry is changed to reach the conflict check, which precedes the report and receipt checks.
  const restoreEntry = alter(f, 'referral-register', decision.proposal.effects[0].payload.referralId, (entry) => ({
    ...entry,
    event: { ...entry.event, externalAuthorityName: 'Another review office' },
  }));
  const stored = { ...receipt, status: 'STORED' };
  assert.throws(() => record({ ...stored, targetSetDigest: digest('other targets') }), {
    code: 'TARGET_SET_MISMATCH',
  });
  assert.throws(() => record(stored), { code: 'REFERRAL_ID_CONFLICT' });
  assert.throws(() => confirm([]), { code: 'REFERRAL_ID_CONFLICT' });
  restoreEntry();
  // The decision status is changed to reach the last check of the confirmation.
  alter(f, 'decision-status', decision.decisionId, (status) => ({
    ...status,
    effectStatus: 'MANUAL_RECONCILIATION_REQUIRED',
  }));
  assert.throws(() => confirm([]), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
  assert.throws(() => confirm([applied.id]), { code: 'APPLICATION_STATUS_STALE' });
  newEvidence();
  assert.throws(() => confirm([]), { code: 'APPLICATION_RECEIPT_SET_MISMATCH' });
  assert.throws(() => confirm([applied.id]), { code: 'APPLICATION_HEAD_STALE' });
});
