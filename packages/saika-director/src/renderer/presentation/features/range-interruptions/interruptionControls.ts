// SPDX-License-Identifier: Apache-2.0
import type { RangeInterruptionCaseDto } from '@/shared/ipc/contracts';
import { pendingRangeCommandLaneIds } from '@/shared/rangeInterruptionCommands';
import { qualificationDecisionSupersessionBlock } from '@/shared/rangeInterruptionLifecycle';

import { formatDuration } from './interruptionFormatting';
import type { DetailAction, RangeInterruptionLaneOption } from './interruptionPresentationTypes';
import {
  interruptionEntryPolicy,
  outstandingQualificationRecovery,
  rangeBatchRecoveryComplete,
  rangeTargetLaneIds,
} from './interruptionRecoveryState';

type OperationTarget =
  { kind: 'lane'; competitionId: string } | { kind: 'range'; competitionId: string; targetLaneIds: string[] };

/** A range retry displays only outstanding Lanes but must submit the original set. */
function operationTarget(
  interruption: RangeInterruptionCaseDto,
  lanes: readonly RangeInterruptionLaneOption[],
  competitionId?: string,
): OperationTarget | null {
  if (!competitionId) return null;
  if (interruption.laneId) return { kind: 'lane', competitionId };
  if (!lanes.length) return null;
  return { kind: 'range', competitionId, targetLaneIds: rangeTargetLaneIds(interruption, lanes) };
}

/** Derive controls from one version of the record, including any changes after a failed command. */
export function interruptionControls(
  interruption: RangeInterruptionCaseDto,
  lanes: readonly RangeInterruptionLaneOption[],
  action: DetailAction,
  competitionId?: string,
) {
  const lane = lanes.find((candidate) => candidate.laneId === interruption.laneId);
  const { latestGrant, allows } = interruptionEntryPolicy(interruption);
  const latestQualificationDecision = interruption.qualificationTimedTargetRecoveryDecisions.at(-1) ?? null;
  const target = operationTarget(interruption, lanes, competitionId);
  const matchingLaneInterruption = lane?.interruption?.interruptionId === interruption.id ? lane.interruption : null;
  const laneRecoveryComplete = matchingLaneInterruption === null || matchingLaneInterruption.status === 'RUNNING_MATCH';
  const operationalRecoveryComplete =
    target?.kind === 'lane' ? laneRecoveryComplete : rangeBatchRecoveryComplete(interruption);
  const outstandingRecovery = outstandingQualificationRecovery(interruption);
  const qualificationDecisionLocked = latestQualificationDecision
    ? qualificationDecisionSupersessionBlock(
        latestQualificationDecision,
        interruption.qualificationRecoveryExecutions,
        interruption.qualificationRecoverySettlements,
      ) !== null
    : false;

  return {
    lane,
    laneControlAvailable: target?.kind === 'lane',
    showPause:
      target !== null &&
      allows('PAUSE_APPLIED') &&
      !interruption.entries.some((entry) => entry.type === 'PAUSE_APPLIED'),
    showEnd: allows('ENDED'),
    showGrant: allows('TIME_GRANTED'),
    showQualificationDecision:
      interruption.status === 'ENDED' && interruption.recommendation?.type === 'QUALIFICATION_TIMED_TARGET',
    showTargetRecovery: interruption.cause === 'SINGLE_TARGET_FAILURE' && interruption.status === 'ENDED',
    resumeGrant: target && allows('RESUME_APPLIED') ? latestGrant : null,
    showMatchResume:
      target !== null &&
      allows('MATCH_RESUMED') &&
      !interruption.entries.some((entry) => entry.type === 'MATCH_RESUMED'),
    operationalRecoveryComplete,
    outstandingRecovery,
    allowFinalization: operationalRecoveryComplete && outstandingRecovery === null,
    latestQualificationDecision,
    qualificationDecisionLocked,
    form: target && operationForm(action, target, interruption, latestGrant),
  };
}

function operationForm(
  action: DetailAction,
  target: OperationTarget,
  interruption: RangeInterruptionCaseDto,
  latestGrant: RangeInterruptionCaseDto['entries'][number] | null,
) {
  const authorizedRemainingSeconds = latestGrant?.authorizedRemainingSeconds ?? null;
  switch (action) {
    case 'PAUSE':
      return {
        operation: action,
        target,
        title: target.kind === 'lane' ? 'Apply Lane STOP' : 'Apply range STOP',
        description:
          target.kind === 'lane'
            ? 'The Lane pauses and saves its remaining time. Its response is recorded here.'
            : `Send independent STOP commands to ${
                pendingRangeCommandLaneIds(interruption.commandBatches, {
                  operation: action,
                  competitionId: target.competitionId,
                  targetLaneIds: target.targetLaneIds,
                }).length
              } Lane(s). Every acknowledgement and failure is retained; retries target only incomplete Lanes.`,
        submitLabel: target.kind === 'lane' ? 'Send STOP' : 'Send range STOP',
        defaultOfficial: interruption.openedBy,
      } as const;
    case 'RESUME':
      if (!latestGrant || authorizedRemainingSeconds === null) return null;
      return {
        operation: action,
        target,
        title: target.kind === 'lane' ? 'Apply authorized Lane resume' : 'Apply authorized range resume',
        description:
          target.kind === 'lane'
            ? `Resume with ${formatDuration(authorizedRemainingSeconds)}${latestGrant.unlimitedSightingShots ? ' in SIGHTING mode' : ' in MATCH mode'}. The recorded grant is not recalculated.`
            : `Use one shared start timestamp for the incomplete Lanes, with ${formatDuration(authorizedRemainingSeconds)} authorized.`,
        submitLabel: target.kind === 'lane' ? 'Resume Lane timer' : 'Resume range timers',
        defaultOfficial: latestGrant.officialName,
      } as const;
    case 'MATCH_RESUME':
      return {
        operation: action,
        target,
        title: target.kind === 'lane' ? 'Resume MATCH fire' : 'Resume range MATCH fire',
        description:
          target.kind === 'lane'
            ? 'Use this only after the athlete has completed the authorized unlimited sighting shots.'
            : 'Use after the authorized range sighting period. Partial outcomes remain retryable by Lane.',
        submitLabel: target.kind === 'lane' ? 'Resume MATCH' : 'Resume range MATCH',
        defaultOfficial: latestGrant?.officialName ?? interruption.openedBy,
      } as const;
    default:
      return null;
  }
}
