import type { LaneCommandRecordStatus } from '@/shared/laneCommandOutcome';
import type { MixedTeamFinalDecisionDto } from '@/shared/ipc/contracts';

import type { MixedTeamFinalEntryInput } from './IMixedTeamFinalControlRepository';

/** What a team checkpoint decision's entries say about it. */
export type MixedTeamFinalDecisionState = Pick<
  MixedTeamFinalDecisionDto,
  'voided' | 'commandCompleted' | 'latestLaneStatuses' | 'commandAttempts'
>;

/**
 * A team decision is void once any VOID entry exists. Each command batch is an attempt; the latest result of each
 * member Lane counts, and the decision is complete when every member Lane's latest result is DONE.
 */
export function mixedTeamFinalDecisionState(
  memberLaneIds: readonly string[],
  entries: readonly MixedTeamFinalEntryInput[],
): MixedTeamFinalDecisionState {
  const commandAttempts = entries.flatMap((entry) =>
    entry.entryType === 'COMMAND_BATCH'
      ? [
          {
            id: entry.id,
            laneResults: entry.commandResults!,
            statement: entry.statement,
            officialName: entry.officialName,
            recordedAt: entry.recordedAt,
          },
        ]
      : [],
  );
  const latestLaneStatuses: Record<string, LaneCommandRecordStatus> = {};
  for (const attempt of commandAttempts) {
    for (const result of attempt.laneResults) latestLaneStatuses[result.laneId] = result.status;
  }
  return {
    voided: entries.some((entry) => entry.entryType === 'VOID'),
    commandCompleted: memberLaneIds.every((laneId) => latestLaneStatuses[laneId] === 'DONE'),
    latestLaneStatuses,
    commandAttempts,
  };
}
