// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { requireAppointment } from '../../authority-registry.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue } from '../../wire.mjs';
import { filedReceipt } from '../cases/case-receipts.mjs';
import { isCurrentDecision, isUnstayed } from '../cases/procedure-records.mjs';

import {
  applicationRecords,
  confirmRecordedApplication,
  matchesDecisionOutbox,
  requireCurrentApplicationDecision,
  requireReceiptSet,
  requireRecord,
  saveNextRecord,
  saveRecord,
  saveStatusRecord,
  unresolvedConflict,
} from './procedure-case.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

export function entryOrder(decision, outbox, effectId) {
  const input = outbox.entryInputs?.find((i) => i.effectId === effectId);
  const effect = decision.proposal.effects.find((e) => e.effectId === effectId);
  requireValue(input && effect?.kind === 'SET_ENTRY_STATUS', 'ENTRY_APPLICATION_MISMATCH');
  return {
    decisionId: decision.decisionId,
    decisionRevision: decision.decisionRevision,
    proposalDigest: decision.proposal.proposalDigest,
    targetSetDigest: digest(decision.proposal.affectedTargets),
    input,
    expectedRevision: effect.target.expectedRevision,
    status: effect.payload.status,
  };
}

function verifyEntryReport({ order, edition, row, previous, venues }) {
  const { input } = order;
  const receipt = row.decisionApplication;
  requireValue(
    input.entryId === row.entryId &&
      input.venueId === edition.venueId &&
      input.scopeId === edition.scopeId &&
      input.sourceEpoch === edition.sourceEpoch &&
      isDeepStrictEqual(input.resultOwner, edition.resultOwner) &&
      receipt.ownerNodeId === input.resultOwner.nodeId &&
      receipt.ownerEpoch === input.resultOwner.epoch &&
      receipt.effectId === input.effectId &&
      receipt.targetId === input.entryId &&
      receipt.decisionId === order.decisionId &&
      receipt.decisionRevision === order.decisionRevision &&
      receipt.proposalDigest === order.proposalDigest &&
      receipt.targetSetDigest === order.targetSetDigest &&
      !receipt.manualReconciliation &&
      !receipt.officeCopyInspection,
    'ENTRY_APPLICATION_MISMATCH',
  );
  if (previous?.revision === receipt.applicationRevision) {
    requireValue(
      isDeepStrictEqual(previous.receipt, receipt) &&
        previous.resultRevisionId === row.resultRevisionId &&
        venues.matchesEntry(input, previous.resultRevisionId, previous.submissionId),
      'APPLICATION_RECEIPT_CONFLICT',
    );
    return false;
  }
  requireValue(
    previous?.status !== 'APPLIED' && receipt.applicationRevision === String(BigInt(previous?.revision ?? '0') + 1n),
    'APPLICATION_REVISION_STALE',
  );
  requireValue(
    venues.matchesEntry(input, row.resultRevisionId) && venues.heldEntryThrough(input, edition.previousSubmissionId),
    'TARGET_REVISION_STALE',
  );
  const applied = receipt.status === 'APPLIED';
  requireValue(
    applied
      ? receipt.resultingRevision === edition.sourceRevision &&
          row.resultRevisionId !== input.resultRevisionId &&
          row.qualification?.status === order.status &&
          receipt.evidenceRefs.some((r) => r.digest === row.qualification.sourceDigest)
      : receipt.resultingRevision === null && row.resultRevisionId === input.resultRevisionId,
    'ENTRY_OUTCOME_MISMATCH',
  );
  requireValue(
    receipt.evidenceRefs.every((ref) => edition.artifactRefs.some((artifact) => artifact.digest === ref.digest)),
    'ENTRY_APPLICATION_EVIDENCE_MISSING',
  );
  return true;
}

// Both the accepted edition and its receipt are recorded in the caller's transaction.
export function recordEntryApplication({
  edition,
  row,
  decision,
  status,
  outbox,
  venues,
  read,
  save,
  saveNext,
  saveStatus,
}) {
  const receipt = row.decisionApplication;
  const { decisionId } = decision;
  const order = entryOrder(decision, outbox, receipt.effectId);
  const last = outbox.entryReceipts[receipt.effectId];
  const previous = last && { ...last, receipt: read('application-receipts', last.id) };
  if (!verifyEntryReport({ order, edition, row, previous, venues })) return;
  const id = randomUUID();
  save('application-receipts', id, 1, receipt);
  const entryReceipts = {
    ...outbox.entryReceipts,
    [receipt.effectId]: {
      id,
      status: receipt.status,
      revision: receipt.applicationRevision,
      submissionId: edition.submissionId,
      resultRevisionId: row.resultRevisionId,
    },
  };
  const pending = outbox.entryInputs
    .filter((i) => entryReceipts[i.effectId]?.status !== 'APPLIED')
    .map((i) => i.entryId);
  const state = pending.length < outbox.entryInputs.length ? 'PARTIALLY_APPLIED' : 'PENDING';
  saveNext('decision-outbox', decisionId, { ...outbox, entryReceipts, applicationState: state });
  saveStatus(status, { effectStatus: state, pendingTargetIds: pending });
}

export function confirmEntryApplications({
  cmd,
  decision,
  current,
  status,
  outbox,
  venueResults,
  saveNext,
  saveStatus,
  recordActor,
}) {
  const { decisionId, proposal } = decision;
  requireValue(cmd.operation === 'ConfirmDecisionApplication', 'VENUE_SUBMISSION_REQUIRED');
  requireValue(cmd.payload.targetSetDigest === digest(proposal.affectedTargets), 'TARGET_SET_MISMATCH');
  requireValue(current.caseRevision === String(BigInt(proposal.expectedCaseRevision) + 1n), 'APPLICATION_HEAD_STALE');
  const ids = proposal.effects.map((e) => outbox.entryReceipts[e.effectId]?.id);
  requireReceiptSet(ids, cmd.payload.receiptIds, !status.pendingTargetIds.length);
  requireValue(venueResults.applicationsCurrent(outbox), 'APPLICATION_HEAD_STALE');
  return confirmRecordedApplication(
    { saveNext, saveStatus, recordActor },
    {
      decisionId,
      outbox,
      status,
      receiptIds: ids,
      alreadyApplied:
        status.effectStatus === 'APPLIED' &&
        outbox.applicationState === 'APPLIED' &&
        isDeepStrictEqual(outbox.applicationReceiptIds, ids),
      statusReady: status.effectStatus === 'PARTIALLY_APPLIED' && outbox.applicationState === status.effectStatus,
      statusChanges: {},
    },
  );
}

/**
 * RecordDecisionApplication and ConfirmDecisionApplication of SET_ENTRY_STATUS decisions.
 * @param {DeliberationStore} store
 */
export function applyEntryDecision(store, application) {
  const { cmd, rid, decision, current, policy, get, now } = application;
  const outbox = get('decision-outbox', rid);
  const records = applicationRecords(store, application, { at: now, evidenceScope: decision.proposal.scope });
  requireCurrentApplicationDecision({
    cmd,
    decision,
    current,
    status: records.status,
    allowExternal: true,
    allowManualStay: true,
  });
  const { proposal } = decision;
  const { proposalDigest, ...proposalBody } = proposal;
  const effect = proposal.effects.find((e) => e.kind === 'MANUAL_OUTCOME_ONLY') ?? proposal.effects[0];
  requireValue(
    effect.kind === 'SET_ENTRY_STATUS' &&
      digest(proposalBody) === proposalDigest &&
      policy.permittedEffectKinds.includes(effect.kind) &&
      matchesDecisionOutbox(outbox, decision),
    'EFFECT_UNAVAILABLE',
  );
  return confirmEntryApplications({
    ...records,
    cmd,
    decision,
    current,
    outbox,
    venueResults: store.venueResults,
  });
}

/** @param {DeliberationStore} store */
export function entryContext(store, actor, decisionId, entryId) {
  const w = actor.workspaceId;
  const { caseId, value: decision } = requireRecord(store, w, 'decisions', decisionId);
  const outbox = requireRecord(store, w, 'decision-outbox', decision.decisionId);
  const status = requireRecord(store, w, 'decision-status', decision.decisionId).value;
  const source = filedReceipt(store.db, w, caseId);
  const current = store.entries.project(w, JSON.parse(source.record));
  const { proposal } = decision;
  requireValue(
    outbox.value.entryInputs?.some(
      (input) =>
        input.entryId === entryId &&
        input.scopeId === actor.scopeId &&
        input.venueId === actor.venueId &&
        isDeepStrictEqual(input.resultOwner, actor.resultOwner),
    ),
    'NOT_FOUND',
    404,
  );
  const { policy, bundle, manifest } = store.resolvePolicy(w, actor.meetId, proposal.procedurePolicyId);
  requireValue(
    decision.statusAtRecord === 'ISSUED' &&
      decision.recordOrigin === 'NATIVE_ISSUANCE' &&
      current.lifecycle === 'DECIDED' &&
      current.admissibility === 'ADMISSIBLE' &&
      current.decisionHeadId === decision.decisionId &&
      current.caseRevision === String(BigInt(proposal.expectedCaseRevision) + 1n) &&
      isCurrentDecision(status, decision.decisionId) &&
      isUnstayed(status) &&
      !unresolvedConflict(store, w, caseId, actor.personId) &&
      digest(manifest) === proposal.ruleManifestDigest &&
      policy.permittedEffectKinds.includes('SET_ENTRY_STATUS') &&
      bundle.appealPolicies.some((p) => p.policyId === proposal.appealPolicyId && p.automaticStay === 'NONE'),
    'DECISION_NOT_CURRENT',
  );
  requireAppointment(
    store.db,
    actor,
    store.venueResults.plans.get(actor.scopeId).scope,
    'RecordDecisionApplication',
    store.clock(),
    'TARGET_OWNER_MANDATE_REQUIRED',
  );
  return { caseId, decision, outbox, status };
}

/** @param {DeliberationStore} store */
export function signedEntryOrder(store, actor, decisionId, entryId) {
  const keys = store.venueResults.config.venueRecordKeys;
  requireValue(
    keys && actor.permission === 'venue-result-submitter' && store.venueResults.assigned(actor, actor.scopeId),
    'NOT_FOUND',
    404,
  );
  const { decision, outbox } = entryContext(store, actor, decisionId, entryId);
  const input = outbox.value.entryInputs.find((i) => i.entryId === entryId);
  const applied = outbox.value.entryReceipts[input.effectId];
  const baseline = applied?.status === 'APPLIED' ? applied : input;
  requireValue(
    store.venueResults.matchesEntry(input, baseline.resultRevisionId, baseline.submissionId),
    'TARGET_REVISION_STALE',
  );
  return signEntryOrder(store, actor, decision, outbox.value, input.effectId);
}

/** @param {DeliberationStore} store */
export function signEntryOrder(store, actor, decision, outbox, effectId) {
  const priorDecisions = [];
  let revision = decision;
  while (revision.supersedesDecisionId) {
    const prior = requireRecord(store, actor.workspaceId, 'decisions', revision.supersedesDecisionId).value;
    requireValue(
      prior.proposal.caseId === decision.proposal.caseId &&
        BigInt(prior.decisionRevision) + 1n === BigInt(revision.decisionRevision),
      'ENTRY_ORDER_LINEAGE_INVALID',
    );
    priorDecisions.push({ decisionId: prior.decisionId, proposalDigest: prior.proposal.proposalDigest });
    revision = prior;
  }
  requireValue(revision.decisionRevision === '1', 'ENTRY_ORDER_LINEAGE_INVALID');
  return store.venueResults.config.venueRecordKeys.issue({
    ...(priorDecisions.length > 0 && { priorDecisions: priorDecisions.reverse() }),
    workspaceId: actor.workspaceId,
    meetId: actor.meetId,
    ...entryOrder(decision, outbox, effectId),
  });
}

function applyIssuedOrder(venues, edition, row, actor) {
  const order = venues.config.venueRecordKeys.verifyOrder(row.issuedOrder);
  const { input } = order;
  const { workspaceId, meetId, scopeId } = edition;
  requireValue(
    order.workspaceId === workspaceId && order.meetId === meetId && input.scopeId === scopeId,
    'ENTRY_ORDER_SCOPE_MISMATCH',
  );
  requireAppointment(
    venues.db,
    actor,
    venues.plans.get(scopeId).scope,
    'RecordDecisionApplication',
    Date.now(),
    'TARGET_OWNER_MANDATE_REQUIRED',
  );
  const baseline = venues.get(actor, input.submissionId);
  requireValue(
    baseline.sourceRevision === order.expectedRevision &&
      baseline.venueId === input.venueId &&
      baseline.scopeId === scopeId &&
      baseline.sourceEpoch === input.sourceEpoch &&
      isDeepStrictEqual(baseline.resultOwner, input.resultOwner) &&
      baseline.ruleDependencies.some((dep) => dep.kind === 'RULE' && dep.digest === input.ruleManifestDigest) &&
      (venues.entryVersion(workspaceId, input.submissionId, input.entryId) ?? null) === input.resultRevisionId,
    'TARGET_REVISION_STALE',
  );
  const ancestry = order.priorDecisions ?? [];
  const root = ancestry[0]?.decisionId ?? order.decisionId;
  requireValue(
    order.decisionRevision === String(ancestry.length + 1) &&
      new Set([...ancestry.map((prior) => prior.decisionId), order.decisionId]).size === ancestry.length + 1,
    'ENTRY_ORDER_LINEAGE_INVALID',
  );
  const seen = venues.db
    .prepare(
      `
      SELECT instruction FROM venue_entry_applications
      WHERE workspace=? AND json_extract(instruction,'$.input.entryId')=? AND
        coalesce(json_extract(instruction,'$.priorDecisions[0].decisionId'),decision)=?
      ORDER BY coalesce(json_array_length(instruction,'$.priorDecisions'),0) DESC LIMIT 1
    `,
    )
    .get(workspaceId, input.entryId, root);
  if (seen) {
    const latest = JSON.parse(seen.instruction);
    const known = [
      ...(latest.priorDecisions ?? []),
      { decisionId: latest.decisionId, proposalDigest: latest.proposalDigest },
    ];
    const supplied = [...ancestry, { decisionId: order.decisionId, proposalDigest: order.proposalDigest }];
    requireValue(isDeepStrictEqual(supplied.slice(0, known.length), known), 'ENTRY_ORDER_SUPERSEDED');
  }
  const key = [workspaceId, order.decisionId, input.effectId];
  const last = venues.db
    .prepare(
      'SELECT receipt,instruction,version,submission,CAST(revision AS TEXT) AS applicationRevision FROM venue_entry_applications WHERE workspace=? AND decision=? AND effect=? ORDER BY revision DESC LIMIT 1',
    )
    .get(...key);
  const receipt = row.decisionApplication;
  requireValue(!last || isDeepStrictEqual(JSON.parse(last.instruction), row.issuedOrder), 'ENTRY_ORDER_CONFLICT');
  const lastReceipt = last && JSON.parse(last.receipt);
  const previous = last && {
    receipt: lastReceipt,
    revision: last.applicationRevision,
    status: lastReceipt.status,
    resultRevisionId: last.version,
    submissionId: last.submission,
  };
  if (verifyEntryReport({ order, edition, row, previous, venues })) {
    venues.db
      .prepare('INSERT INTO venue_entry_applications VALUES(?,?,?,?,?,?,?,?)')
      .run(
        ...key,
        BigInt(receipt.applicationRevision),
        edition.submissionId,
        row.resultRevisionId,
        JSON.stringify(receipt),
        JSON.stringify(row.issuedOrder),
      );
  }
}

/** @param {DeliberationStore} store */
export function recordEntryApplications(store, edition, entries, actor) {
  for (const row of entries.values()) {
    const receipt = row.decisionApplication;
    if (row.issuedOrder && !receipt) throw new ApiError(422, 'APPLICATION_RECEIPT_REQUIRED');
    if (!receipt) continue;
    const w = edition.workspaceId;
    if (row.issuedOrder && store.venueResults.config.venueRecordKeys?.isLocal(edition.resultOwner)) {
      applyIssuedOrder(store.venueResults, edition, row, actor);
      continue;
    }
    const { caseId, decision, outbox, status } = entryContext(store, actor, receipt.decisionId, row.entryId);
    if (store.venueResults.config.venueRecordKeys?.requiresOwner(edition.resultOwner)) {
      requireValue(
        row.issuedOrder &&
          isDeepStrictEqual(row.issuedOrder, signEntryOrder(store, actor, decision, outbox.value, receipt.effectId)),
        'ENTRY_ORDER_MISMATCH',
      );
    } else requireValue(!row.issuedOrder, 'UNREGISTERED_ENTRY_ORDER');
    recordEntryApplication({
      edition,
      row,
      decision,
      status,
      outbox: outbox.value,
      venues: store.venueResults,
      read: (kind, id) => requireRecord(store, w, kind, id).value,
      save: (kind, id, version, value) => saveRecord(store, w, caseId, kind, id, version, value, actor),
      saveNext: (kind, id, value) => saveNextRecord(store, w, caseId, kind, id, value, actor),
      saveStatus: (value, changes) => saveStatusRecord(store, w, caseId, value, changes, actor),
    });
  }
}
