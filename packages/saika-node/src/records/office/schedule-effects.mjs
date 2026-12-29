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
