// SPDX-License-Identifier: Apache-2.0
// @ts-check

// The organizer applies the run effect. The procedure official records any accompanying office obligations.
/** @param {Pick<import('@sasakiuri/saika-protocol/v3').DecisionProposal,'caseId'|'effects'>} proposal */
export function scheduledChanges(proposal) {
  const changes = proposal.effects.filter((effect) => effect.kind === 'CHANGE_LIFECYCLE');
  if (!changes.length || new Set(changes.map((effect) => effect.payload.runId)).size !== changes.length) return null;
  for (const effect of proposal.effects) {
    if (
      effect.kind === 'MANUAL_OUTCOME_ONLY' &&
      effect.target.targetKind === 'PROCEDURE' &&
      effect.target.targetId === proposal.caseId
    )
      continue;
    if (
      effect.kind !== 'CHANGE_LIFECYCLE' ||
      effect.target.targetKind !== 'RUN' ||
      effect.target.targetId !== effect.payload.runId ||
      !(effect.payload.action === 'CANCEL' || (changes.length === 1 && effect.payload.action === 'POSTPONE'))
    )
      return null;
  }
  return changes;
}

/**
 * @typedef {Extract<import('@sasakiuri/saika-protocol/v3').DecisionEffect,
 *   { kind: 'MANUAL_OUTCOME_ONLY' }>['payload']} ManualPayload
 */

/**
 * The caller has identified the office ruling. Only a postponement can carry
 * a second effect, and that effect must postpone the corresponding run.
 * @param {import('@sasakiuri/saika-protocol/v3').DecisionProposal} proposal
 * @param {ManualPayload['officePostponement']} postponement
 */
export function allowedTimetableEffects(proposal, postponement) {
  if (proposal.effects.length === 1) return true;
  return Boolean(
    postponement && proposal.effects.length === 2 && scheduledChanges(proposal)?.[0].payload.action === 'POSTPONE',
  );
}
