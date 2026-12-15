// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';
import { scheduledChanges } from '../office/scheduled-runs.mjs';

import { confirmEntryApplications } from './entry-decision-application.mjs';
import { withdrawalBasisCurrent } from './filed-selection-withdrawal.mjs';
import { officeCopyInspectionTime } from './office-copy-delivery.mjs';
import { checkOfficeHallRelease } from './office-hall-return.mjs';
import { recordRosterDisposition } from './office-roster-ruling.mjs';

function requireValue(value, code, status = 409) {
  if (!value) throw new ApiError(status, code);
}

/** Each command runs in the target owner's SQLite transaction, after the case, mandate and conflict checks. */
export function applyDecisionEffects(context) {
  const { db, cmd, actor, decision, current, status, outbox, policy, ownerNodeId, ownerEpoch, save, recordActor } =
    context;
  const { operation, payload } = cmd;
  const confirming = operation === 'ConfirmDecisionApplication';
  const request = confirming ? payload : payload.receipt;
  const { proposal, authority, decisionId, decisionRevision } = decision;
  const { proposalDigest, ...proposalBody } = proposal;
  const runChanges = scheduledChanges(proposal);
  const target = proposal.affectedTargets.find((t) => t.targetKind === 'PROCEDURE') ?? proposal.affectedTargets[0],
    effect = proposal.effects.find((e) => e.kind === 'MANUAL_OUTCOME_ONLY') ?? proposal.effects[0];
  requireValue(
    decision.statusAtRecord === 'ISSUED' &&
      ['NATIVE_ISSUANCE', 'VERIFIED_EXTERNAL_FACT'].includes(decision.recordOrigin) &&
      current.decisionHeadId === decisionId &&
      current.lifecycle === 'DECIDED' &&
      (effect.kind === 'SET_ADMISSIBILITY'
        ? current.caseKind === 'APPEAL' && ['UNDECIDED', effect.payload.status].includes(current.admissibility)
        : current.admissibility === 'ADMISSIBLE') &&
      status.currentHeadId === decisionId &&
      status.reviewStatus === 'CURRENT' &&
      request.decisionRevision === decisionRevision &&
      request.decisionId === decisionId,
    'DECISION_NOT_CURRENT',
  );
  if (status.stayedEffectIds.length) {
    const known = new Set(proposal.effects.map((item) => item.effectId));
    requireValue(
      proposal.effects.every((item) => item.kind === 'MANUAL_OUTCOME_ONLY') &&
        status.stayedEffectIds.every((id) => known.has(id)),
      'DECISION_NOT_CURRENT',
    );
    requireValue(!confirming && !status.stayedEffectIds.includes(request.effectId), 'DECISION_EFFECT_STAYED');
  }
  if (outbox.exhibitionClockPapers) {
    requireValue(
      context.exhibitionClocks && digest(proposalBody) === proposalDigest,
      'EXHIBITION_CLOCK_OWNER_REQUIRED',
    );
    return context.exhibitionClocks.apply(context);
  }
  if (outbox.entryInputs) {
    requireValue(
      effect.kind === 'SET_ENTRY_STATUS' &&
        digest(proposalBody) === proposalDigest &&
        policy.permittedEffectKinds.includes(effect.kind) &&
        outbox.decisionId === decisionId &&
        isDeepStrictEqual(
          outbox.effects,
          proposal.effects.map((e) => e.effectId),
        ),
      'EFFECT_UNAVAILABLE',
    );
    return confirmEntryApplications(context);
  }
  requireValue(
    digest(proposalBody) === proposalDigest &&
      (runChanges
        ? proposal.effects.every((e) => policy.permittedEffectKinds.includes(e.kind))
        : proposal.affectedTargets.length === 1 &&
          target.targetKind === 'PROCEDURE' &&
          target.targetId === current.caseId &&
          proposal.effects.every(
            (e) => isDeepStrictEqual(e.target, target) && policy.permittedEffectKinds.includes(e.kind),
          ) &&
          target.expectedRevision === proposal.expectedCaseRevision),
    'EFFECT_UNAVAILABLE',
  );
  requireValue(
    outbox.decisionId === decisionId &&
      isDeepStrictEqual(
        outbox.effects,
        proposal.effects.map((e) => e.effectId),
      ),
    'APPLICATION_OUTBOX_MISMATCH',
  );
  const registered =
    hasTable(db, 'procedure_owner') && db.prepare('SELECT node,epoch FROM procedure_owner WHERE singleton=1').get();
  requireValue(
    registered &&
      registered.node === ownerNodeId &&
      registered.epoch === ownerEpoch &&
      target.ownerNodeId === ownerNodeId &&
      target.ownerEpoch === ownerEpoch,
    'TARGET_OWNER_STALE',
  );
  const manual = proposal.effects.every((e) => e.kind === 'MANUAL_OUTCOME_ONLY');
  requireValue(
    manual ||
      runChanges ||
      (proposal.effects.length === 1 &&
        ['REFERRAL_ONLY', 'SET_ADMISSIBILITY', 'SET_APPEAL_DISPOSITION'].includes(effect.kind)),
    'EFFECT_UNAVAILABLE',
  );
  const binding = {
    MANUAL_OUTCOME_ONLY: actor.manualOutcomeOwner,
    REFERRAL_ONLY: actor.referralOwner,
    SET_ADMISSIBILITY: actor.admissibilityOwner,
    SET_APPEAL_DISPOSITION: actor.appealDispositionOwner,
  }[effect.kind];
  if (!confirming)
    requireValue(binding?.nodeId === ownerNodeId && binding.epoch === ownerEpoch, 'TARGET_OWNER_MANDATE_REQUIRED', 403);
  const targetSetDigest = digest(proposal.affectedTargets);
  requireValue(request.targetSetDigest === targetSetDigest, 'TARGET_SET_MISMATCH');
  const issuedRevision = BigInt(proposal.expectedCaseRevision) + 1n;
  const issuedDigest = digest({
    previous: proposal.factsDigest,
    event: { decisionId, cutDigest: authority.ballotCutDigest ?? proposal.evidenceCutDigest, proposalDigest },
  });
  const state = { issuedRevision, issuedDigest, targetSetDigest };
  const result = manual || runChanges ? manualOutcome(context, state) : applyLocalProcedure(context, state);
  if (!confirming) return result;
  const receiptIds = result;
  const pending = proposal.effects.some((e) => e.kind === 'MANUAL_OUTCOME_ONLY')
    ? 'MANUAL_RECONCILIATION_REQUIRED'
    : 'PENDING';
  if (
    status.effectStatus === 'APPLIED' &&
    status.pendingTargetIds.length === 0 &&
    outbox.applicationState === 'APPLIED' &&
    isDeepStrictEqual(outbox.applicationReceiptIds, receiptIds)
  )
    return resourceRef('decision-status', decisionId);
  requireValue(
    outbox.applicationState === pending &&
      status.effectStatus === pending &&
      isDeepStrictEqual(
        status.pendingTargetIds,
        proposal.affectedTargets.filter((t) => !runChanges || t.targetKind !== 'RUN').map((t) => t.targetId),
      ),
    'APPLICATION_STATUS_STALE',
  );
  recordRosterDisposition(context, receiptIds);
  recordActor();
  const next = String(BigInt(status.statusRevision) + 1n);
  const outboxVersion = db
    .prepare(
      "SELECT CAST(MAX(version) AS TEXT) AS n FROM procedure_records WHERE workspace=? AND kind='decision-outbox' AND id=?",
    )
    .get(cmd.workspaceId, decisionId).n;
  save('decision-outbox', decisionId, BigInt(outboxVersion) + 1n, {
    ...outbox,
    applicationState: 'APPLIED',
    applicationReceiptIds: receiptIds,
  });
  return save('decision-status', decisionId, next, {
    ...status,
    statusRevision: next,
    effectStatus: 'APPLIED',
    pendingTargetIds: [],
  });
}

function applyLocalProcedure(
  {
    db,
    cmd,
    actor,
    decision,
    current,
    status,
    outbox,
    ownerNodeId,
    ownerEpoch,
    get,
    save,
    change,
    verifyEvidence,
    recordActor,
    now,
  },
  { issuedRevision, issuedDigest, targetSetDigest },
) {
  const { operation, payload, commandId } = cmd;
  const confirming = operation === 'ConfirmDecisionApplication';
  const request = confirming ? payload : payload.receipt;
  const { proposal, decisionId, decisionRevision } = decision;
  const { proposalDigest } = proposal;
  const target = proposal.affectedTargets[0],
    effect = proposal.effects[0];
  const resultingRevision = String(issuedRevision + 1n);
  const finality = effect.kind === 'SET_ADMISSIBILITY';
  const remit = effect.kind === 'SET_APPEAL_DISPOSITION';
  const kind = {
    SET_ADMISSIBILITY: 'admissibility-register',
    SET_APPEAL_DISPOSITION: 'remand-register',
    REFERRAL_ONLY: 'referral-register',
  }[effect.kind];
  const entryId = effect.kind === 'REFERRAL_ONLY' ? effect.payload.referralId : effect.effectId;
  const patch = finality ? { admissibility: effect.payload.status } : {};
  const event = {
    decisionId,
    decisionRevision,
    proposalDigest,
    targetSetDigest,
    effectId: effect.effectId,
    ...(finality
      ? { caseId: current.caseId, appealedDecisionId: current.appealedDecisionId, ...patch }
      : remit
        ? {
            appealCaseId: current.caseId,
            targetDecisionId: effect.payload.targetDecisionId,
            rehearingCaseId: effect.payload.remand.rehearingCaseId,
          }
        : { referralId: effect.payload.referralId, externalAuthorityName: effect.payload.externalAuthorityName }),
  };
  const appliedDigest = digest({ previous: issuedDigest, event });
  const existing = db
    .prepare('SELECT case_id,record FROM procedure_records WHERE workspace=? AND kind=? AND id=?')
    .get(cmd.workspaceId, kind, entryId);
  const entry = existing && JSON.parse(existing.record);
  if (entry)
    requireValue(
      existing.case_id === current.caseId && isDeepStrictEqual(entry.event, event),
      finality ? 'ADMISSIBILITY_RECORD_CONFLICT' : 'REFERRAL_ID_CONFLICT',
    );
  if (!confirming) {
    requireValue(request.status === 'APPLIED', 'APPLICATION_STATUS_UNAVAILABLE', 422);
    const receipt = validateRecord('ApplicationReceipt', {
      decisionId,
      decisionRevision,
      proposalDigest,
      targetSetDigest,
      effectId: effect.effectId,
      targetId: target.targetId,
      ownerNodeId,
      ownerEpoch,
      applicationRevision: '1',
      resultingRevision,
      status: 'APPLIED',
      evidenceRefs: request.evidenceRefs,
    });
    requireValue(isDeepStrictEqual(request, receipt), 'APPLICATION_RECEIPT_MISMATCH');
    if (entry) {
      requireValue(!finality || current.admissibility === effect.payload.status, 'APPLICATION_HEAD_STALE');
      requireValue(
        isDeepStrictEqual(get('application-receipts', entry.receiptId), receipt),
        'APPLICATION_RECEIPT_CONFLICT',
      );
      return resourceRef('application-receipts', entry.receiptId);
    }
    requireValue(
      (!finality || current.admissibility === 'UNDECIDED') &&
        outbox.applicationState === 'PENDING' &&
        status.effectStatus === 'PENDING' &&
        isDeepStrictEqual(status.pendingTargetIds, [current.caseId]) &&
        current.caseRevision === String(issuedRevision) &&
        current.caseDigest === issuedDigest,
      'TARGET_REVISION_STALE',
    );
    for (const ref of receipt.evidenceRefs) verifyEvidence(ref);
    recordActor();
    save(kind, entryId, 1, {
      event,
      receiptId: commandId,
      ownerNodeId,
      ownerEpoch,
      appliedByPersonId: actor.personId,
      appliedAt: now,
      caseRevision: resultingRevision,
      caseDigest: appliedDigest,
    });
    change(event, patch);
    return save('application-receipts', commandId, 1, receipt);
  }
  requireValue(entry && isDeepStrictEqual(payload.receiptIds, [entry.receiptId]), 'APPLICATION_RECEIPT_SET_MISMATCH');
  const receipt = get('application-receipts', entry.receiptId);
  requireValue(
    (!finality || current.admissibility === effect.payload.status) &&
      receipt.status === 'APPLIED' &&
      receipt.decisionId === decisionId &&
      receipt.decisionRevision === decisionRevision &&
      receipt.effectId === effect.effectId &&
      receipt.targetId === current.caseId &&
      receipt.proposalDigest === proposalDigest &&
      receipt.ownerNodeId === ownerNodeId &&
      receipt.ownerEpoch === ownerEpoch &&
      receipt.targetSetDigest === targetSetDigest &&
      receipt.resultingRevision === resultingRevision &&
      entry.caseRevision === resultingRevision &&
      entry.caseDigest === appliedDigest &&
      current.caseRevision === resultingRevision &&
      current.caseDigest === appliedDigest,
    'APPLICATION_HEAD_STALE',
  );
  return [entry.receiptId];
}

function manualOutcome(
  { db, cmd, actor, decision, current, policy, status, outbox, get, save, verifyEvidence, recordActor, now },
  { issuedRevision, issuedDigest },
) {
  const { decisionId, proposal } = decision;
  const { effects, proposalDigest } = proposal;
  const runChanges = scheduledChanges(proposal);
  const confirming = cmd.operation === 'ConfirmDecisionApplication';
  requireValue(
    current.caseRevision === String(issuedRevision) && current.caseDigest === issuedDigest,
    confirming ? 'APPLICATION_HEAD_STALE' : 'TARGET_REVISION_STALE',
  );
  const records = `FROM procedure_records WHERE workspace=? AND case_id=? AND kind='application-receipts'
    AND json_extract(record,'$.decisionId')=?`;
  const keys = [cmd.workspaceId, current.caseId, decisionId];
  if (effects[0].payload.selectionWithdrawal && (confirming || cmd.payload.receipt.status === 'APPLIED')) {
    const check = get('selection-withdrawals', decisionId);
    requireValue(withdrawalBasisCurrent(db, cmd.workspaceId, check), 'SELECTION_WITHDRAWAL_STANDINGS_REVIEW_REQUIRED');
  }
  if (confirming) {
    const applied = db
      .prepare(
        `SELECT id,json_extract(record,'$.effectId') AS effectId ${records}
      AND json_extract(record,'$.status')='APPLIED'`,
      )
      .all(...keys);
    const byEffect = new Map(applied.map(({ id, effectId }) => [effectId, id]));
    const receiptIds = effects.map((effect) => byEffect.get(effect.effectId));
    requireValue(
      receiptIds.every(Boolean) &&
        receiptIds.length === cmd.payload.receiptIds.length &&
        isDeepStrictEqual([...receiptIds].sort(), [...cmd.payload.receiptIds].sort()),
      'APPLICATION_RECEIPT_SET_MISMATCH',
    );
    return receiptIds;
  }
  const receipt = cmd.payload.receipt;
  const manualEffect = effects.find((e) => e.effectId === receipt.effectId && e.kind === 'MANUAL_OUTCOME_ONLY');
  requireValue(manualEffect, 'APPLICATION_RECEIPT_MISMATCH');
  const target = manualEffect.target;
  requireValue(
    receipt.proposalDigest === proposalDigest &&
      receipt.targetId === target.targetId &&
      receipt.ownerNodeId === target.ownerNodeId &&
      receipt.ownerEpoch === target.ownerEpoch,
    'APPLICATION_RECEIPT_MISMATCH',
  );
  if (receipt.status === 'APPLIED') {
    requireValue(receipt.resultingRevision === current.caseRevision, 'APPLICATION_RECEIPT_MISMATCH');
    const attestation = receipt.manualReconciliation;
    requireValue(
      attestation &&
        attestation.personId === actor.personId &&
        attestation.statement.trim() &&
        Date.parse(attestation.observedAt) >= Date.parse(decision.issuedAt.recordedAt) &&
        Date.parse(attestation.observedAt) <= Date.parse(now) &&
        receipt.evidenceRefs.length,
      'MANUAL_RECONCILIATION_PROOF_REQUIRED',
      422,
    );
    const appliedEffect = manualEffect;
    if (appliedEffect.payload.officeHallReturn)
      checkOfficeHallRelease(
        cmd.workspaceId,
        decision,
        appliedEffect,
        policy.officeHallReturnRule,
        receipt,
        verifyEvidence,
      );
    const {
      officeCopyDelivery: change,
      officeTimetableReview,
      officePostponement,
      officeRosterChange,
      entryCategoryCorrection,
      selectionWithdrawal,
    } = appliedEffect.payload;
    if (change) {
      const observed = Date.parse(attestation.observedAt);
      if (change.correction)
        requireValue(
          officeCopyInspectionTime(db, cmd.workspaceId, decision) <= observed,
          'OFFICE_COPY_CORRECTION_REQUIRED',
        );
      requireValue(
        Date.parse(change.validFrom) <= observed && observed < Date.parse(change.validUntil),
        'OFFICE_COPY_DELIVERY_OUTSIDE_PERIOD',
      );
    }
    if (officePostponement)
      requireValue(
        receipt.evidenceRefs.some(
          (ref) =>
            ['DOCUMENT', 'SIGNED_MINUTES'].includes(ref.kind) &&
            ref.digest === officePostponement.revisedTimetableDigest,
        ),
        'OFFICE_POSTPONEMENT_PAPER_REQUIRED',
      );
    if (entryCategoryCorrection)
      requireValue(
        receipt.evidenceRefs.some(
          (ref) => ref.kind === 'DOCUMENT' && ref.digest === entryCategoryCorrection.revisedDigest,
        ),
        'ENTRY_CATEGORY_REVISED_PAPER_REQUIRED',
      );
    if (selectionWithdrawal)
      requireValue(
        receipt.evidenceRefs.some(
          (ref) => ref.kind === 'DOCUMENT' && ref.digest === selectionWithdrawal.revisedListDigest,
        ),
        'SELECTION_WITHDRAWAL_REVISED_LIST_REQUIRED',
      );
    if (
      change ||
      officeTimetableReview ||
      officePostponement ||
      officeRosterChange ||
      entryCategoryCorrection ||
      selectionWithdrawal
    ) {
      const observed = Date.parse(attestation.observedAt);
      const pin = get('decision-notice-policy', decisionId);
      const served = new Set(
        status.noticeIds.flatMap((id) => {
          const notice = get('notices', id);
          return notice.service?.event === 'RECEIVED' && Date.parse(notice.fact.occurredAt) <= observed
            ? notice.recipientRefs
            : [];
        }),
      );
      requireValue(
        status.noticeState === 'RECIPIENTS_CONFIRMED' &&
          pin.recipientsKnown &&
          pin.requiredRecipients.every((id) => served.has(id)),
        selectionWithdrawal
          ? 'SELECTION_WITHDRAWAL_NOTICE_REQUIRED'
          : entryCategoryCorrection
            ? 'ENTRY_CATEGORY_NOTICE_REQUIRED'
            : change
              ? 'OFFICE_COPY_DELIVERY_NOTICE_REQUIRED'
              : officeRosterChange
                ? 'ROSTER_RULING_NOTICE_REQUIRED'
                : 'OFFICE_TIMETABLE_NOTICE_REQUIRED',
      );
    }
  } else
    requireValue(receipt.resultingRevision === null && !receipt.manualReconciliation, 'APPLICATION_RECEIPT_MISMATCH');
  const effectRecords = records + " AND json_extract(record,'$.effectId')=?";
  const key = [...keys, receipt.effectId];
  const existing = db
    .prepare(`SELECT id, record ${effectRecords} AND json_extract(record,'$.applicationRevision')=?`)
    .get(...key, receipt.applicationRevision);
  if (existing) {
    requireValue(isDeepStrictEqual(JSON.parse(existing.record), receipt), 'APPLICATION_RECEIPT_CONFLICT');
    return resourceRef('application-receipts', existing.id);
  }
  const last = db
    .prepare(
      `SELECT json_extract(record,'$.applicationRevision') AS revision,
    json_extract(record,'$.status') AS status ${effectRecords} ORDER BY rowid DESC LIMIT 1`,
    )
    .get(...key);
  requireValue(
    last?.status !== 'APPLIED' && receipt.applicationRevision === String(BigInt(last?.revision ?? '0') + 1n),
    'APPLICATION_REVISION_STALE',
  );
  requireValue(
    status.effectStatus === 'MANUAL_RECONCILIATION_REQUIRED' &&
      outbox.applicationState === status.effectStatus &&
      isDeepStrictEqual(
        status.pendingTargetIds,
        proposal.affectedTargets.filter((t) => !runChanges || t.targetKind !== 'RUN').map((t) => t.targetId),
      ),
    'APPLICATION_STATUS_STALE',
  );
  for (const ref of receipt.evidenceRefs) verifyEvidence(ref);
  recordActor();
  return save('application-receipts', cmd.commandId, 1, receipt);
}
