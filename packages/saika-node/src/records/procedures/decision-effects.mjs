// SPDX-License-Identifier: MIT
// @ts-check
// The decision effects this Node applies, one entry each, for the phases after drafting: whether an issued
// proposal's targets are still the ones it was drafted on, what the decision outbox records for its application,
// how the application is recorded and confirmed, and whether the decided case may close. Drafting checks the kinds
// in proposals.mjs, in the order that decides which refusal a proposal receives; the owner bindings of the kinds
// are in records/authority/effect-owners.mjs.
import { isDeepStrictEqual } from 'node:util';

import { ApiError } from '../../wire.mjs';
import { procedureRecord } from '../cases/procedure-records.mjs';
import { scheduledChanges } from '../office/scheduled-runs.mjs';

import { applyStayOrder, paperStaySource } from './paper-effect-stays.mjs';
import { requireRecord } from './procedure-case.mjs';
import { applyReconsiderationPermit, reconsiderationSource } from './reconsideration.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

/** Whether `check` passes; a refusal with one of `statuses` answers false. */
function passes(check, statuses = [409]) {
  try {
    check();
    return true;
  } catch (error) {
    if (error instanceof ApiError && statuses.includes(error.status)) return false;
    throw error;
  }
}
const firstEffect = (kind) => (proposal) => proposal.effects[0].kind === kind;
/**
 * The local case revision establishes the head of this procedure only.
 * @param {DeliberationStore} store
 */
function localTargetsCurrent(store, w, proposal, current) {
  return proposal.affectedTargets.every(
    (t) =>
      t.targetKind === 'PROCEDURE' &&
      t.targetId === current.caseId &&
      t.ownerNodeId === store.ownerNodeId &&
      t.ownerEpoch === store.ownerEpoch &&
      t.expectedRevision === current.caseRevision,
  );
}

/**
 * @typedef {object} DecisionEffect
 * @property {string} name The effect kind, or the procedure the entry stands for.
 * @property {(proposal: any) => boolean} selects Whether the entry decides the proposal. The first entry that
 *   selects a proposal decides it.
 * @property {(store: DeliberationStore, w: string, proposal: any, current: any, actor: any, manifest: any) => boolean}
 *   targetsCurrent Whether the targets are still at the revisions the proposal names, at issuance.
 * @property {(store: DeliberationStore, w: string, decision: any) => object} [outbox] What the outbox records for the
 *   application, besides the effects.
 * @property {(store: DeliberationStore, application: any) => any} [apply] Records or confirms the application.
 *   Default: the shared application of decision-application.mjs.
 * @property {(closure: { current: any, decision: any, outbox: any, venueResults: any }) => boolean} closable
 *   Whether the case may close on the applied and served decision.
 * @property {bigint} [appliedRevisions] The case revisions that applying the decision adds to the decided case.
 *   Closure requires the case at the issued revision plus these. Default: none.
 */

/** @type {DecisionEffect[]} */
const decisionEffects = [
  {
    name: 'AUTHORIZE_TIME_RELIEF',
    selects: firstEffect('AUTHORIZE_TIME_RELIEF'),
    targetsCurrent(store, w, proposal, current) {
      if (!store.exhibitionClocks?.owns(proposal)) return false;
      const filed = procedureRecord(store.db, w, 'exhibition-clock-papers', proposal.proposalId);
      if (filed?.caseId !== current.caseId) return false;
      const papers = filed.value;
      return passes(() => {
        for (const effect of proposal.effects) store.exhibitionClocks.accounting(effect, papers[effect.effectId]);
      });
    },
    outbox: (store, w, decision) =>
      decision.recordOrigin === 'NATIVE_ISSUANCE'
        ? {
            exhibitionClockPapers: requireRecord(store, w, 'exhibition-clock-papers', decision.proposal.proposalId)
              .value,
          }
        : {},
    closable: ({ decision, outbox }) =>
      decision.recordOrigin === 'NATIVE_ISSUANCE' &&
      !!outbox.exhibitionClockPapers &&
      decision.proposal.effects.every((e) => e.kind === 'AUTHORIZE_TIME_RELIEF'),
  },
  {
    name: 'AUTHORIZE_RECONSIDERATION',
    selects: firstEffect('AUTHORIZE_RECONSIDERATION'),
    targetsCurrent: (store, w, proposal, current, actor) =>
      passes(() => reconsiderationSource(store, w, actor, current, proposal)),
    apply: applyReconsiderationPermit,
    closable: ({ decision, outbox }) =>
      decision.proposal.effects.length === 1 &&
      decision.proposal.effects[0].kind === 'AUTHORIZE_RECONSIDERATION' &&
      !!outbox.reconsiderationReceiptId,
  },
  {
    name: 'SET_STAY',
    selects: firstEffect('SET_STAY'),
    targetsCurrent: (store, w, proposal, current, actor) =>
      passes(() => paperStaySource(store, w, actor, current, proposal)),
    apply: applyStayOrder,
    // The order is applied at the original decision; its own case keeps the issued revision.
    closable: ({ decision, outbox }) => decision.proposal.effects.length === 1 && !!outbox.stayReceiptId,
  },
  {
    name: 'SET_ENTRY_STATUS',
    selects: firstEffect('SET_ENTRY_STATUS'),
    targetsCurrent(store, w, proposal, current) {
      const frozen = requireRecord(store, w, 'entry-decision-inputs', proposal.proposalId);
      return (
        frozen.caseId === current.caseId &&
        isDeepStrictEqual(frozen.value, store.venueResults?.decisionInputs(proposal))
      );
    },
    outbox: (store, w, decision) => ({
      entryInputs: requireRecord(store, w, 'entry-decision-inputs', decision.proposal.proposalId).value,
      entryReceipts: {},
    }),
    closable: ({ decision, outbox, venueResults }) =>
      venueResults?.applicationsCurrent(outbox) &&
      decision.proposal.effects.every((e) => e.kind === 'SET_ENTRY_STATUS'),
  },
  {
    name: 'CHANGE_LIFECYCLE',
    // Scheduled run changes, with manual outcomes on the case. The organizer applies the run changes.
    selects: (proposal) => !!scheduledChanges(proposal),
    targetsCurrent: (store, w, proposal, current, actor, manifest) =>
      passes(() => store.scheduledRuns.checkOrder(proposal, current, manifest, scheduledChanges(proposal)), [404, 409]),
    closable: () => true,
  },
  {
    // A merits ruling on an admitted appeal, recorded in the appeal case by its application.
    name: 'SET_APPEAL_DISPOSITION',
    selects: firstEffect('SET_APPEAL_DISPOSITION'),
    targetsCurrent: localTargetsCurrent,
    appliedRevisions: 1n,
    closable: ({ current, decision: { proposal } }) =>
      proposal.effects.length === 1 &&
      proposal.affectedTargets.length === 1 &&
      proposal.affectedTargets[0].targetId === current.caseId,
  },
  {
    // MANUAL_OUTCOME_ONLY, REFERRAL_ONLY and SET_ADMISSIBILITY on the decided case.
    name: 'LOCAL_PROCEDURE',
    selects: () => true,
    targetsCurrent: localTargetsCurrent,
    closable: ({ current, decision: { proposal } }) =>
      proposal.affectedTargets.length === 1 &&
      proposal.affectedTargets[0].targetId === current.caseId &&
      proposal.effects.every((effect) => effect.kind === 'MANUAL_OUTCOME_ONLY'),
  },
];

/** The entry that decides a proposal. */
export function decisionEffect(proposal) {
  return /** @type {DecisionEffect} */ (decisionEffects.find((effect) => effect.selects(proposal)));
}
