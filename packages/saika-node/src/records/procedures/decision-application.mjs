// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { resolveIssuedProcedure } from '../../rule-manifest.mjs';
import { requireValue } from '../../wire.mjs';
import { procedureRecord } from '../cases/procedure-records.mjs';
import { scheduledChanges } from '../office/schedule-effects.mjs';

import { checkCaseEffect } from './appeal-jurisdiction.mjs';
import { decisionApplicationEffect, decisionEffect } from './decision-effects.mjs';
import { applyManualOutcome } from './manual-decision-application.mjs';
import { verifyOfficeCopyInspection } from './office-copy-delivery.mjs';
import { confirmPapers } from './paper-extensions.mjs';
import {
  applicationRecords,
  changeCase,
  confirmRecordedApplication,
  initialEffectStatus,
  issuanceEvent,
  matchesDecisionOutbox,
  requireCurrentApplicationDecision,
  requireEffectOwnerMandate,
  requireRecord,
  unresolvedConflict,
} from './procedure-case.mjs';
import { procedureContext } from './procedure-context.mjs';
import { applyRegisterEntry } from './register-decision-application.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

function pendingTargetIds(proposal, runChanges) {
  return proposal.affectedTargets.filter((t) => !runChanges || t.targetKind !== 'RUN').map((t) => t.targetId);
}

/**
 * A run change may include an office effect. A register entry belongs to one decided case.
 * @param {import('@sasakiuri/saika-protocol/v3').DecisionProposal} proposal
 * @param {import('@sasakiuri/saika-protocol/v3').AffectedTarget} target
 * @param {ReturnType<typeof scheduledChanges>} runChanges
 * @param {string} caseId
 * @param {import('@sasakiuri/saika-protocol/v3').AuthorityPolicy} policy
 */
function availableEffects(proposal, target, runChanges, caseId, policy) {
  const { proposalDigest, ...proposalBody } = proposal;
  if (digest(proposalBody) !== proposalDigest) return false;
  const permitted = (effect) => policy.permittedEffectKinds.includes(effect.kind);
  if (runChanges) return proposal.effects.every(permitted);
  return (
    proposal.affectedTargets.length === 1 &&
    target.targetKind === 'PROCEDURE' &&
    target.targetId === caseId &&
    proposal.effects.every((effect) => isDeepStrictEqual(effect.target, target) && permitted(effect)) &&
    target.expectedRevision === proposal.expectedCaseRevision
  );
}

function requireApplicationOwner({ db, ownerNodeId, ownerEpoch }, target) {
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
}

/**
 * The application of the effects that this module records itself. Each command runs in the target owner's SQLite
 * transaction, after the case, mandate and conflict checks.
 */
function applyDecisionEffects(context) {
  const { cmd, actor, decision, current, status, outbox, policy, ownerNodeId, ownerEpoch } = context;
  const { proposal, decisionId } = decision;
  const runChanges = scheduledChanges(proposal);
  const target = proposal.affectedTargets.find((t) => t.targetKind === 'PROCEDURE') ?? proposal.affectedTargets[0],
    effect = proposal.effects.find((e) => e.kind === 'MANUAL_OUTCOME_ONLY') ?? proposal.effects[0];
  const { confirming, request, targetSetDigest } = requireCurrentApplicationDecision({
    cmd,
    decision,
    current,
    status,
    allowExternal: true,
    allowManualStay: true,
    admissibilityCheck:
      effect.kind === 'SET_ADMISSIBILITY'
        ? (item) => item.caseKind === 'APPEAL' && ['UNDECIDED', effect.payload.status].includes(item.admissibility)
        : null,
  });
  requireValue(availableEffects(proposal, target, runChanges, current.caseId, policy), 'EFFECT_UNAVAILABLE');
  requireValue(matchesDecisionOutbox(outbox, decision), 'APPLICATION_OUTBOX_MISMATCH');
  requireApplicationOwner(context, target);
  const manual = proposal.effects.every((e) => e.kind === 'MANUAL_OUTCOME_ONLY');
  const { register } = decisionEffect(proposal);
  requireValue(manual || runChanges || (proposal.effects.length === 1 && register), 'EFFECT_UNAVAILABLE');
  if (!confirming) requireEffectOwnerMandate(actor, effect.kind, { nodeId: ownerNodeId, epoch: ownerEpoch });
  requireValue(request.targetSetDigest === targetSetDigest, 'TARGET_SET_MISMATCH');
  const issuedRevision = BigInt(proposal.expectedCaseRevision) + 1n;
  const issuedDigest = digest({
    previous: proposal.factsDigest,
    event: issuanceEvent(decision),
  });
  const pendingTargets = pendingTargetIds(proposal, runChanges);
  const state = { issuedRevision, issuedDigest, targetSetDigest, confirming, pendingTargets };
  const result =
    manual || runChanges ? applyManualOutcome(context, state) : applyRegisterEntry(context, state, register);
  if (!confirming) return result;
  const receiptIds = result;
  const pending = initialEffectStatus(proposal);
  return confirmRecordedApplication(context, {
    decisionId,
    outbox,
    status,
    receiptIds,
    alreadyApplied:
      status.effectStatus === 'APPLIED' &&
      status.pendingTargetIds.length === 0 &&
      outbox.applicationState === 'APPLIED' &&
      isDeepStrictEqual(outbox.applicationReceiptIds, receiptIds),
    statusReady:
      outbox.applicationState === pending &&
      status.effectStatus === pending &&
      isDeepStrictEqual(status.pendingTargetIds, pendingTargets),
    beforeConfirm: () => confirmPapers(context, receiptIds),
  });
}

/**
 * @param {DeliberationStore} store
 * @param {string} w
 * @param {import('./procedure-operations.mjs').CommandFor<'RecordDecisionApplication'|'ConfirmDecisionApplication'>} cmd
 */
export function applyDecision(store, w, actor, cmd, bytes) {
  const rid = cmd.operation === 'RecordDecisionApplication' ? cmd.payload.receipt.decisionId : cmd.payload.decisionId;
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
  if (cmd.operation === 'RecordDecisionApplication' && cmd.payload.receipt.officeCopyInspection)
    verifyOfficeCopyInspection(store.db, store.blobs, w, actor, decision, cmd.payload.receipt, now);
  const application = { w, actor, cmd, bytes, rid, caseId, owner: ctx.owner, decision, current, policy, get, now };
  const outbox = procedureRecord(store.db, w, 'decision-outbox', rid)?.value;
  return (decisionApplicationEffect(decision.proposal, outbox).apply ?? applyRecordedEffects)(store, application);
}

/**
 * The application of the effects that this module records itself (register entries and manual outcomes).
 * @param {DeliberationStore} store
 */
function applyRecordedEffects(store, application) {
  const { w, actor, cmd, rid, owner, decision, current, policy, get, now } = application;
  return applyDecisionEffects({
    db: store.db,
    cmd,
    actor,
    decision,
    current,
    policy,
    ...applicationRecords(store, application, { at: now, evidenceScope: decision.proposal.scope }),
    outbox: get('decision-outbox', rid),
    ownerNodeId: store.ownerNodeId,
    ownerEpoch: store.ownerEpoch,
    get,
    now,
    change: (event, patch = {}) => changeCase(store, w, current, patch, event),
    filedPaper: (hash) => store.blobs.content(w, owner, hash, current.scope),
  });
}
