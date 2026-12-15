// SPDX-License-Identifier: MIT
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { resolveIssuedProcedure } from '../../rule-manifest.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';
import { procedureRecord } from '../cases/procedure-records.mjs';
import { scheduledChanges } from '../office/scheduled-runs.mjs';

import { checkCaseEffect } from './appeal-jurisdiction.mjs';
import { confirmEntryApplications } from './entry-decision-application.mjs';
import { withdrawalBasisCurrent } from './filed-selection-withdrawal.mjs';
import { officeCopyInspectionTime, verifyOfficeCopyInspection } from './office-copy-delivery.mjs';
import { checkOfficeHallRelease } from './office-hall-return.mjs';
import { recordRosterDisposition } from './office-roster-ruling.mjs';
import { paperStaySource, reconcilePaperStay, stayedEffects } from './paper-effect-stays.mjs';
import {
  changeCase,
  recordCommand,
  requireRecord,
  saveNextRecord,
  saveRecord,
  saveStatusRecord,
  unresolvedConflict,
} from './procedure-case.mjs';
import { procedureContext } from './procedure-context.mjs';
import { applyReconsideration, reconsiderationSource } from './reconsideration.mjs';

function requireValue(value, code, status = 409) {
  if (!value) throw new ApiError(status, code);
}

/** Each command runs in the target owner's SQLite transaction, after the case, mandate and conflict checks. */
export function applyDecisionEffects(context) {
  const { db, cmd, actor, decision, current, status, outbox, policy, ownerNodeId, ownerEpoch } = context;
  const { saveNext, saveStatus, recordActor } = context;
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
  saveNext('decision-outbox', decisionId, {
    ...outbox,
    applicationState: 'APPLIED',
    applicationReceiptIds: receiptIds,
  });
  return saveStatus(status, { effectStatus: 'APPLIED', pendingTargetIds: [] });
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
  const existing = procedureRecord(db, cmd.workspaceId, kind, entryId);
  const entry = existing?.value;
  if (entry)
    requireValue(
      existing.caseId === current.caseId && isDeepStrictEqual(entry.event, event),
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

export function applyDecision(store, w, actor, cmd, bytes) {
  const rid = cmd.payload.decisionId ?? cmd.payload.receipt.decisionId;
  const { caseId, value: decision } = requireRecord(store, w, 'decisions', rid);
  requireValue(cmd.targetId === caseId || cmd.targetId === rid, 'COMMAND_TARGET_MISMATCH', 422);
  const ctx = procedureContext(store, w, actor, caseId, cmd.operation);
  const { current, manifest } = ctx;
  let { policy, bundle } = ctx;
  checkCaseEffect(store, w, ctx, decision.proposal);
  requireValue(!unresolvedConflict(store, w, caseId, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
  const get = (kind, id) => {
    const row = requireRecord(store, w, kind, id);
    requireValue(row.caseId === caseId, 'NOT_FOUND', 404);
    return row.value;
  };
  const currentManifestDigest = digest(manifest);
  if (decision.recordOrigin === 'VERIFIED_EXTERNAL_FACT') {
    const audit = get('external-verifications', decision.authority.externalVerificationId);
    requireValue(
      audit.decisionId === rid &&
        audit.proposalDigest === decision.proposal.proposalDigest &&
        audit.verifiedByPersonId === decision.recordedByPersonId &&
        audit.reviewingPolicyId === policy.policyId &&
        audit.reviewingPolicyRevision === policy.policyRevision &&
        audit.reviewingManifestDigest === currentManifestDigest,
      'EXTERNAL_AUTHORITY_STALE',
    );
    requireValue(
      decision.proposal.effects.every((e) => policy.permittedEffectKinds.includes(e.kind)),
      'EFFECT_UNAVAILABLE',
    );
    if (
      decision.proposal.ruleManifestDigest !== currentManifestDigest ||
      decision.authority.policyId !== policy.policyId
    )
      ({ policy, bundle } = resolveIssuedProcedure(store.db, w, actor.meetId, decision));
  } else requireValue(decision.proposal.ruleManifestDigest === currentManifestDigest, 'ROUTING_STALE');
  requireValue(
    bundle.appealPolicies.find((p) => p.policyId === decision.proposal.appealPolicyId)?.automaticStay === 'NONE',
    'AUTOMATIC_STAY_REVIEW_REQUIRED',
  );
  const now = new Date(store.clock()).toISOString();
  if (cmd.payload.receipt?.officeCopyInspection)
    verifyOfficeCopyInspection(store.db, store.blobs, w, actor, decision, cmd.payload.receipt, now);
  if (decision.proposal.effects[0].kind === 'SET_STAY') {
    const outbox = requireRecord(store, w, 'decision-outbox', rid);
    const { source, original, sourceStatus, sourceOutbox, orders } = paperStaySource(
      store,
      w,
      actor,
      current,
      decision.proposal,
      Boolean(outbox.value.stayReceiptId),
    );
    return reconcilePaperStay({
      cmd,
      actor,
      decision,
      current,
      sourceStatus,
      orders,
      status: get('decision-status', rid),
      outbox: outbox.value,
      get,
      recordActor: () => recordCommand(store, w, caseId, actor, cmd.commandId, bytes),
      verifyEvidence: (ref) => store.blobs.content(w, actor.principalId, ref.digest, current.scope),
      save: (kind, id, rev, value) => saveRecord(store, w, caseId, kind, id, rev, value, actor),
      saveNext: (kind, id, value) => saveNextRecord(store, w, caseId, kind, id, value, actor),
      saveStatus: (value, changes) => saveStatusRecord(store, w, caseId, value, changes, actor),
      changeSource: (active) => {
        saveNextRecord(
          store,
          w,
          source.caseId,
          'decision-outbox',
          original.decisionId,
          { ...sourceOutbox.value, paperStayOrders: active },
          actor,
        );
        saveStatusRecord(store, w, source.caseId, sourceStatus, { stayedEffectIds: stayedEffects(active) }, actor);
      },
    });
  }
  if (decision.proposal.effects[0].kind === 'AUTHORIZE_RECONSIDERATION') {
    const { source, original, previousStatus } = reconsiderationSource(store, w, actor, current, decision.proposal, {
      applied: true,
    });
    requireValue(!unresolvedConflict(store, w, source.caseId, actor.personId), 'CONFLICT_REVIEW_REQUIRED');
    const outbox = requireRecord(store, w, 'decision-outbox', rid);
    return applyReconsideration({
      cmd,
      actor,
      decision,
      current,
      source,
      original,
      status: get('decision-status', rid),
      outbox: outbox.value,
      get,
      save: (kind, id, rev, value) => saveRecord(store, w, caseId, kind, id, rev, value, actor),
      saveNext: (kind, id, value) => saveNextRecord(store, w, caseId, kind, id, value, actor),
      saveStatus: (value, changes) => saveStatusRecord(store, w, caseId, value, changes, actor),
      recordActor: () => recordCommand(store, w, caseId, actor, cmd.commandId, bytes),
      verifyEvidence: (ref) => store.blobs.content(w, actor.principalId, ref.digest, current.scope),
      reopen: (basis) => {
        saveStatusRecord(store, w, source.caseId, previousStatus, { reviewStatus: 'REVIEW_REQUIRED' }, actor);
        changeCase(
          store,
          w,
          source,
          { lifecycle: 'ROUTED', closureRecord: undefined, reconsideration: basis },
          { authorizationDecisionId: rid, receiptId: cmd.commandId, basis },
        );
      },
    });
  }
  return applyDecisionEffects({
    exhibitionClocks: store.exhibitionClocks,
    venueResults: store.venueResults,
    db: store.db,
    cmd,
    actor,
    decision,
    current,
    policy,
    status: get('decision-status', rid),
    outbox: get('decision-outbox', rid),
    ownerNodeId: store.ownerNodeId,
    ownerEpoch: store.ownerEpoch,
    get,
    now,
    save: (kind, id, version, body) => saveRecord(store, w, caseId, kind, id, version, body, actor),
    saveNext: (kind, id, body) => saveNextRecord(store, w, caseId, kind, id, body, actor),
    saveStatus: (value, changes) => saveStatusRecord(store, w, caseId, value, changes, actor),
    change: (event, patch = {}) => changeCase(store, w, current, patch, event),
    verifyEvidence: (ref) => store.blobs.content(w, actor.principalId, ref.digest, decision.proposal.scope),
    recordActor: () => recordCommand(store, w, caseId, actor, cmd.commandId, bytes, now),
  });
}
