// SPDX-License-Identifier: Apache-2.0
import type {
  RangeInterruptionCauseDto,
  RangeInterruptionPhaseDto,
  QualificationRecoveryExecutionDto,
  RANGE_INTERRUPTION_ENTRY_TYPES,
  RANGE_INTERRUPTION_STATUSES,
} from './ipc/contracts/rangeInterruptions.contract';

type EntryType = (typeof RANGE_INTERRUPTION_ENTRY_TYPES)[number];
type Status = (typeof RANGE_INTERRUPTION_STATUSES)[number];

/**
 * The status that an interruption's entries leave it in, with its latest time grant. The status fold stays with
 * the recorded entries: a reopening restores the operational status, which a lifecycle table cannot express.
 */
export interface RangeInterruptionEntryState {
  readonly status: Status;
  readonly grantEntry: { readonly unlimitedSightingShots: boolean | null } | null;
}

/**
 * Why an interruption in the status cannot be changed, or null when it can. A void interruption takes nothing; a
 * closed one takes only what `closedAllowed` permits (reopening, voiding or a scope link).
 */
export function rangeInterruptionChangeRefusal(status: Status, closedAllowed: boolean): string | null {
  if (status === 'VOID') return 'A voided range interruption cannot be changed';
  if (status === 'CLOSED' && !closedAllowed) {
    return 'A closed range interruption must be reopened before it can be changed';
  }
  return null;
}

/**
 * Why a Qualification timed-target interruption may not record the Lane timer entry, or null when it may: it grants
 * and resumes through its own decision and execution workflow.
 */
export function qualificationTimedTargetEntryRefusal(type: EntryType): string | null {
  return type === 'TIME_GRANTED' || type === 'RESUME_APPLIED' || type === 'MATCH_RESUMED'
    ? 'Qualification timed-target recovery must use its separate decision and execution workflow'
    : null;
}

/** Why the entry may not follow the interruption's status and grant, or null when it may. */
export function rangeInterruptionTransitionRefusal(state: RangeInterruptionEntryState, type: EntryType): string | null {
  switch (type) {
    case 'PAUSE_APPLIED':
      return state.status === 'OPEN' ? null : 'A pause can only be recorded before the interruption ends';
    case 'ENDED':
      return state.status === 'OPEN' ? null : 'Only an open interruption can be ended';
    case 'TIME_GRANTED':
      return state.status === 'ENDED' || state.status === 'GRANTED'
        ? null
        : 'End the interruption before recording a time grant';
    case 'RESUME_APPLIED':
      return state.status === 'GRANTED' ? null : 'Record the authorized time grant before applying a resume';
    case 'MATCH_RESUMED':
      if (state.status !== 'RESUMED') return 'The Lane timer must be resumed before MATCH fire is resumed';
      return state.grantEntry?.unlimitedSightingShots
        ? null
        : 'MATCH resume is only a separate step when sighting shots were authorized';
    case 'CLOSED':
      return state.status === 'OPEN' ? 'End the interruption before closing its record' : null;
    case 'REOPENED':
      return state.status === 'CLOSED' ? null : 'Only a closed range interruption can be reopened';
    case 'NOTE':
    case 'VOID':
      return null;
  }
}

/**
 * Why the entry may not be recorded on the interruption, or null when it may, checked in main's order: void or
 * closed, the Qualification timed-target workflow, then the status. Closing a Qualification timed-target interruption
 * also needs its recovery carried out (`qualificationRecoveryOutstanding`).
 */
export function rangeInterruptionEntryRefusal(
  state: RangeInterruptionEntryState,
  type: EntryType,
  qualificationTimedTarget: boolean,
): string | null {
  return (
    rangeInterruptionChangeRefusal(state.status, type === 'REOPENED' || type === 'VOID') ??
    (qualificationTimedTarget ? qualificationTimedTargetEntryRefusal(type) : null) ??
    rangeInterruptionTransitionRefusal(state, type)
  );
}

/** A matching interruption can capture a series snapshot once a Lane is selected. */
export function qualificationRecoveryRefusal(
  cause: RangeInterruptionCauseDto,
  phase: RangeInterruptionPhaseDto,
): string | null {
  if (!['ATHLETE_NON_FAULT', 'ALL_TARGET_FAILURE', 'SINGLE_TARGET_FAILURE'].includes(cause)) {
    return 'ISSF 8.8.1 Qualification recovery applies only to a safety or technical interruption';
  }
  return phase === 'MATCH' ? null : 'Qualification series recovery requires a MATCH interruption';
}

export function retryableRecoveryStart(status: QualificationRecoveryExecutionDto['status']): boolean {
  return status === 'REQUESTED' || status === 'COMMAND_FAILED';
}

interface RecoveryDecision {
  readonly id: string;
  readonly authorizedRecovery: { readonly seriesRecovery: { readonly treatment: string } };
}

interface RecoveryRun {
  readonly decisionId: string;
  readonly phase: 'EXTRA_SIGHTING' | 'SERIES_RECOVERY';
  readonly status: string;
}

interface RecoverySettlement {
  readonly decisionId: string;
  readonly status: string;
}

/** True while a recovery run is still active or awaits adjudication, so its decision must stand. */
export function blocksDecisionSupersession(run: Pick<RecoveryRun, 'phase' | 'status'>): boolean {
  if (run.status === 'CANCELLED') return false;
  return run.phase !== 'EXTRA_SIGHTING' || run.status !== 'COMPLETED';
}

/**
 * Why the latest recovery decision may not be superseded, or null when it may: a run that blocks it, or a
 * retain-series settlement already requested for it. Only the latest decision's runs can still be active.
 */
export function qualificationDecisionSupersessionBlock(
  latest: RecoveryDecision,
  runs: readonly RecoveryRun[],
  settlements: readonly RecoverySettlement[],
): 'ACTIVE_RUN' | 'SETTLEMENT_REQUESTED' | null {
  if (runs.some(blocksDecisionSupersession)) return 'ACTIVE_RUN';
  if (
    latest.authorizedRecovery.seriesRecovery.treatment === 'KEEP_RECORDED_SERIES' &&
    settlements.some((settlement) => settlement.decisionId === latest.id)
  ) {
    return 'SETTLEMENT_REQUESTED';
  }
  return null;
}

/**
 * What the latest Qualification recovery decision still needs before its interruption closes, or null once it was
 * carried out: its retain-series settlement applied, or its series recovery adjudicated.
 */
export function qualificationRecoveryOutstanding(
  decisions: readonly RecoveryDecision[],
  runs: readonly RecoveryRun[],
  settlements: readonly RecoverySettlement[],
): 'DECISION' | 'SETTLEMENT' | 'SERIES_ADJUDICATION' | null {
  const decision = decisions.at(-1);
  if (!decision) return 'DECISION';
  if (decision.authorizedRecovery.seriesRecovery.treatment === 'KEEP_RECORDED_SERIES') {
    const settlement = settlements.find((candidate) => candidate.decisionId === decision.id);
    return settlement?.status === 'APPLIED' ? null : 'SETTLEMENT';
  }
  const seriesRun = runs.find((run) => run.decisionId === decision.id && run.phase === 'SERIES_RECOVERY');
  return seriesRun?.status === 'ADJUDICATED' ? null : 'SERIES_ADJUDICATION';
}

/** The shots a recovery run is authorized to fire. */
export function authorizedRecoveryShotCount(
  authorization:
    | { readonly phase: 'EXTRA_SIGHTING'; readonly shotsToFire: number }
    | { readonly phase: 'SERIES_RECOVERY'; readonly seriesRecovery: { readonly shotsToFire: number } },
): number {
  return authorization.phase === 'EXTRA_SIGHTING'
    ? authorization.shotsToFire
    : authorization.seriesRecovery.shotsToFire;
}
