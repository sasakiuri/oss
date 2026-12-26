// SPDX-License-Identifier: Apache-2.0

/** The parts of a Final script step that decide how it may be confirmed or skipped. */
interface FinalStep {
  readonly kind: string;
  readonly effect: {
    readonly type: string;
    readonly participantSelection?: string;
    readonly requiredParticipantCount?: number;
  };
}

/** Checks and announcements without a Lane effect may be skipped with a reason before confirmation. */
export function finalStepSkippable(step: FinalStep): boolean {
  return step.effect.type === 'NONE' && (step.kind === 'CHECK' || step.kind === 'ANNOUNCEMENT');
}

/** The number of Lanes an official selects for a timed-target step, when the step states one. */
export function officialSelectionCount(step: FinalStep): number | undefined {
  return step.effect.type === 'RUN_TIMED_TARGET' && step.effect.participantSelection === 'OFFICIAL_SELECTED'
    ? step.effect.requiredParticipantCount
    : undefined;
}

/**
 * Why the step cannot run on that many eligible Lanes, or null when it can: an officially selected step needs exactly
 * its stated count, a tied-only step at least two.
 */
export function finalStepSelectionIssue(
  step: FinalStep,
  eligibleLaneCount: number,
): 'OFFICIAL_SELECTION_COUNT' | 'TIED_TOO_FEW' | null {
  const selection = step.effect.participantSelection;
  if (selection === 'TIED_ONLY' && eligibleLaneCount < 2) return 'TIED_TOO_FEW';
  if (selection === 'OFFICIAL_SELECTED' && eligibleLaneCount !== officialSelectionCount(step)) {
    return 'OFFICIAL_SELECTION_COUNT';
  }
  return null;
}

/** Whether a run waits at a main-branch checkpoint, where a shoot-off branch may start. */
export function awaitingMainCheckpoint(
  branch: string,
  current: { readonly status: string; readonly step: FinalStep } | null | undefined,
): boolean {
  return branch === 'MAIN' && current?.status === 'AWAITING_CONFIRMATION' && current.step.effect.type === 'CHECKPOINT';
}

/** A shoot-off unit's total over its Lanes' shots of the round. */
export function shootOffUnitTotalX10(
  unit: { readonly laneIds: readonly string[] },
  shots: readonly { readonly laneId: string; readonly scoreX10: number }[],
): number {
  return shots.filter((shot) => unit.laneIds.includes(shot.laneId)).reduce((total, shot) => total + shot.scoreX10, 0);
}
