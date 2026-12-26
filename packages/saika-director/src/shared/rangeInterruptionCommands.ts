// SPDX-License-Identifier: Apache-2.0
import type { LaneCommandStatus } from './laneCommandOutcome';
import type { RANGE_COMMAND_OPERATIONS } from './ipc/contracts/rangeInterruptions.contract';

/** The operation, competition and intended Lanes that make range batches retries of one another. */
export interface RangeCommandScope {
  readonly operation: (typeof RANGE_COMMAND_OPERATIONS)[number];
  readonly competitionId: string;
  readonly targetLaneIds: readonly string[];
}

/** A recorded range command batch: its scope and the outcome of each Lane it commanded. */
interface RangeCommandBatchOutcomes<O extends RangeCommandOutcome> extends RangeCommandScope {
  readonly outcomes: readonly O[];
}

interface RangeCommandOutcome {
  readonly laneId: string;
  readonly status: LaneCommandStatus;
}

/** The latest outcome of each Lane over the batches of one range command scope, in recording order. */
export function latestRangeCommandOutcomes<O extends RangeCommandOutcome>(
  batches: readonly RangeCommandBatchOutcomes<O>[],
  scope: RangeCommandScope,
): Map<string, O> {
  const latest = new Map<string, O>();
  for (const batch of batches) {
    if (
      batch.operation !== scope.operation ||
      batch.competitionId !== scope.competitionId ||
      !sameLaneSet(batch.targetLaneIds, scope.targetLaneIds)
    ) {
      continue;
    }
    for (const outcome of batch.outcomes) latest.set(outcome.laneId, outcome);
  }
  return latest;
}

/**
 * The intended Lanes whose latest outcome in the scope is not an acknowledgement: main commands these on a retry, and
 * the range command is complete when none is left.
 */
export function pendingRangeCommandLaneIds(
  batches: readonly RangeCommandBatchOutcomes<RangeCommandOutcome>[],
  scope: RangeCommandScope,
): string[] {
  const latest = latestRangeCommandOutcomes(batches, scope);
  return scope.targetLaneIds.filter((laneId) => latest.get(laneId)?.status !== 'done');
}

function sameLaneSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}
