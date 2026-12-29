// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The decision effects this Node applies, one entry each, for the phases after drafting: whether an issued
// proposal's targets are still the ones it was drafted on, what the decision outbox records for its application,
// how the application is recorded and confirmed, and whether the decided case may close. Drafting checks the kinds
// in proposals.mjs, in the order that decides which refusal a proposal receives; the owner bindings of the kinds
// are in records/authority/effect-owners.mjs.
import { isDeepStrictEqual } from 'node:util';

import { ApiError } from '../../wire.mjs';
import { procedureRecord } from '../cases/procedure-records.mjs';
import { scheduledChanges } from '../office/schedule-effects.mjs';

import { applyEntryDecision } from './entry-decision-application.mjs';
import { applyExhibitionClockRelief } from './exhibition-clocks.mjs';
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

/** A decision of manual outcomes on the decided case alone closes it once applied and served. */
function manualOutcomesOnCase({ current, decision: { proposal } }) {
  return (
    proposal.affectedTargets.length === 1 &&
    proposal.affectedTargets[0].targetId === current.caseId &&
    proposal.effects.every((effect) => effect.kind === 'MANUAL_OUTCOME_ONLY')
  );
}

/**
 * @typedef {object} DecisionEffect
 * @property {string} name The effect kind, or the procedure the entry stands for.
 * @property {(proposal: any) => boolean} selects Whether the entry decides the proposal. The first entry that
 *   selects a proposal decides it.
 * @property {(proposal: any, outbox: any) => boolean} [applies] Whether the entry applies an issued decision from its
 *   recorded outbox. Default: `selects(proposal)`.
 * @property {(store: DeliberationStore, w: string, proposal: any, current: any, actor: any, manifest: any) => boolean}
 *   targetsCurrent Whether the targets are still at the revisions the proposal names, at issuance.
 * @property {(store: DeliberationStore, w: string, decision: any) => object} [outbox] What the outbox records for the
 *   application, besides the effects.
 * @property {(store: DeliberationStore, application: any) => any} [apply] Records or confirms the application.
 *   Default: the shared application of decision-application.mjs.
 * @property {RegisterApplication} [register] The shared application records the effect, the proposal's only one, in
 *   a register entry of the decided case.
 * @property {(store: DeliberationStore) => boolean} [available] Whether this Node can apply the effect kind.
 *   Default: it can.
 * @property {(closure: { current: any, decision: any, outbox: any, venueResults: any }) => boolean} closable
 *   Whether the case may close on the applied and served decision.
 * @property {string} [closureAdmissibility] The case admissibility required to close on the decision.
 *   Default: `'ADMISSIBLE'`.
 * @property {bigint} [appliedRevisions] The case revisions that applying the decision adds to the decided case.
 *   Closure requires the case at the issued revision plus these. Default: none.
 *
 * @typedef {object} RegisterApplication
 * @property {string} kind The procedure record kind of the register.
 * @property {(effect: any) => string} entryId The register entry of the effect.
 * @property {(effect: any, current: any) => object} event The fields of the application event besides the decision,
 *   proposal, target set and effect, in their stored order.
 * @property {(effect: any) => object} [patch] What applying the effect sets in the case. Default: nothing.
 * @property {(effect: any, current: any) => boolean} [open] Whether the case still awaits the application, besides
 *   its revision. Default: it does.
 * @property {string} conflictCode Refuses a register entry of the same ID with another event.
 */

/** @type {DecisionEffect[]} */
const decisionEffects = [
  {
    name: 'AUTHORIZE_TIME_RELIEF',
    selects: firstEffect('AUTHORIZE_TIME_RELIEF'),
    applies: (_proposal, outbox) => !!outbox?.exhibitionClockPapers,
    // Time relief is applied to the attempt clocks of the registered exhibition score sheet.
    available: (store) => !!store.exhibitionClocks,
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
    apply: applyExhibitionClockRelief,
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
    applies: (_proposal, outbox) => !!outbox?.entryInputs,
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
    apply: applyEntryDecision,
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
    register: {
      kind: 'remand-register',
      entryId: (effect) => effect.effectId,
      event: (effect, current) => ({
        appealCaseId: current.caseId,
        targetDecisionId: effect.payload.targetDecisionId,
        rehearingCaseId: effect.payload.remand.rehearingCaseId,
      }),
      conflictCode: 'REFERRAL_ID_CONFLICT',
    },
    appliedRevisions: 1n,
    closable: ({ current, decision: { proposal } }) =>
      proposal.effects.length === 1 &&
      proposal.affectedTargets.length === 1 &&
      proposal.affectedTargets[0].targetId === current.caseId,
  },
  {
    name: 'REFERRAL_ONLY',
    selects: firstEffect('REFERRAL_ONLY'),
    targetsCurrent: localTargetsCurrent,
    register: {
      kind: 'referral-register',
      entryId: (effect) => effect.payload.referralId,
      event: (effect) => ({
        referralId: effect.payload.referralId,
        externalAuthorityName: effect.payload.externalAuthorityName,
      }),
      conflictCode: 'REFERRAL_ID_CONFLICT',
    },
    closable: () => false,
  },
  {
    // The finality of an appeal: whether it is admissible.
    name: 'SET_ADMISSIBILITY',
    selects: firstEffect('SET_ADMISSIBILITY'),
    targetsCurrent: localTargetsCurrent,
    register: {
      kind: 'admissibility-register',
      entryId: (effect) => effect.effectId,
      event: (effect, current) => ({
        caseId: current.caseId,
        appealedDecisionId: current.appealedDecisionId,
        admissibility: effect.payload.status,
      }),
      patch: (effect) => ({ admissibility: effect.payload.status }),
      open: (effect, current) => current.admissibility === 'UNDECIDED',
      conflictCode: 'ADMISSIBILITY_RECORD_CONFLICT',
    },
    appliedRevisions: 1n,
    closureAdmissibility: 'INADMISSIBLE',
    closable: ({ current, decision }) => {
      const { proposal } = decision;
      const [effect] = proposal.effects;
      return (
        effect.payload.status === 'INADMISSIBLE' &&
        current.caseKind === 'APPEAL' &&
        !!current.appealedDecisionId &&
        decision.appealReview?.decisionId === current.appealedDecisionId &&
        decision.appealReview.ordinaryAppealAllowed === false &&
        proposal.effects.length === 1 &&
        effect.payload.caseId === current.caseId &&
        proposal.affectedTargets.length === 1 &&
        effect.target.targetKind === 'PROCEDURE' &&
        effect.target.targetId === current.caseId
      );
    },
  },
  {
    // MANUAL_OUTCOME_ONLY on the decided case, and kinds this Node does not apply.
    name: 'LOCAL_PROCEDURE',
    selects: () => true,
    targetsCurrent: localTargetsCurrent,
    closable: manualOutcomesOnCase,
  },
];

/** Whether this Node can apply decisions of the effect kind. */
export function appliesEffect(store, kind) {
  return decisionEffects.find((effect) => effect.name === kind)?.available?.(store) ?? true;
}

/** The entry that decides a proposal. */
export function decisionEffect(proposal) {
  return /** @type {DecisionEffect} */ (decisionEffects.find((effect) => effect.selects(proposal)));
}

/** The entry that applies an issued decision, honoring outbox-backed application routes. */
export function decisionApplicationEffect(proposal, outbox) {
  return /** @type {DecisionEffect} */ (
    decisionEffects.find((effect) => (effect.applies ? effect.applies(proposal, outbox) : effect.selects(proposal)))
  );
}
