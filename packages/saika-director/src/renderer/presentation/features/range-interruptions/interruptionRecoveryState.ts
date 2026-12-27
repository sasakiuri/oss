// SPDX-License-Identifier: Apache-2.0
import type { QualificationRecoveryExecutionDto, RangeInterruptionCaseDto } from '@/shared/ipc/contracts';

import { pendingRangeCommandLaneIds } from '@/shared/rangeInterruptionCommands';
import { qualificationRecoveryOutstanding, rangeInterruptionEntryRefusal } from '@/shared/rangeInterruptionLifecycle';

import { type RangeInterruptionLaneOption } from './interruptionPresentationTypes';

type InterruptionEntry = RangeInterruptionCaseDto['entries'][number];

/** Buttons and audit options must use the same grant and entry rules as the recorded interruption. */
export function interruptionEntryPolicy(interruption: RangeInterruptionCaseDto) {
  const { entries, status, qualificationTimedTargetContext } = interruption;
  let grantEntry: InterruptionEntry | null = null;
  for (let index = entries.length - 1; index >= 0; index--) {
    const entry = entries[index]!;
    if (entry.type === 'TIME_GRANTED') {
      grantEntry = entry;
      break;
    }
  }
  const state = { status, grantEntry };
  return {
    latestGrant: grantEntry,
    allows: (type: InterruptionEntry['type']) =>
      rangeInterruptionEntryRefusal(state, type, qualificationTimedTargetContext !== null) === null,
  };
}

/** What a Qualification timed-target interruption's recovery still needs before it closes; null otherwise. */
export function outstandingQualificationRecovery(
  interruption: RangeInterruptionCaseDto,
): ReturnType<typeof qualificationRecoveryOutstanding> {
  if (!interruption.qualificationTimedTargetContext) return null;
  return qualificationRecoveryOutstanding(
    interruption.qualificationTimedTargetRecoveryDecisions,
    interruption.qualificationRecoveryExecutions,
    interruption.qualificationRecoverySettlements,
  );
}

export function rangeTargetLaneIds(
  interruption: RangeInterruptionCaseDto,
  lanes: readonly RangeInterruptionLaneOption[],
): string[] {
  return interruption.commandBatches.at(0)?.targetLaneIds ?? lanes.map((lane) => lane.laneId);
}

export function rangeBatchRecoveryComplete(interruption: RangeInterruptionCaseDto): boolean {
  return interruption.commandBatches.every(
    (batch) => pendingRangeCommandLaneIds(interruption.commandBatches, batch).length === 0,
  );
}

export function cancellableRecoveryRun(
  execution: QualificationRecoveryExecutionDto | null,
): execution is QualificationRecoveryExecutionDto {
  return Boolean(execution && ['ACCEPTED', 'RUNNING', 'CANCELLING'].includes(execution.status));
}

export function canAdjudicateRecoveryRun(
  execution: QualificationRecoveryExecutionDto | null,
): execution is QualificationRecoveryExecutionDto {
  return Boolean(execution && ['COMPLETED', 'ADJUDICATING', 'ADJUDICATION_FAILED'].includes(execution.status));
}

export function activeRecoveryFiring(status: QualificationRecoveryExecutionDto['status'] | undefined): boolean {
  return Boolean(status && ['REQUESTED', 'ACCEPTED', 'RUNNING', 'CANCELLING'].includes(status));
}
