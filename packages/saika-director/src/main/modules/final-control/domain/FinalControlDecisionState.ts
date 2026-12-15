import type { FinalControlDecisionDto } from '@/shared/ipc/contracts';

import type { FinalControlEntryInput } from './IFinalControlRepository';

/** What a checkpoint decision's entries say about it. */
export type FinalControlDecisionState = Pick<
  FinalControlDecisionDto,
  'voided' | 'commandCompleted' | 'commandAttempts'
>;

/**
 * A decision is void once any VOID entry exists and complete once any retirement command result is DONE; every
 * command result is an attempt, in recording order.
 */
export function finalControlDecisionState(entries: readonly FinalControlEntryInput[]): FinalControlDecisionState {
  const commandAttempts = entries.flatMap((entry) =>
    entry.entryType === 'COMMAND_RESULT'
      ? [
          {
            id: entry.id,
            commandId: entry.commandId!,
            status: entry.commandStatus!,
            statement: entry.statement,
            officialName: entry.officialName,
            recordedAt: entry.recordedAt,
          },
        ]
      : [],
  );
  return {
    voided: entries.some((entry) => entry.entryType === 'VOID'),
    commandCompleted: commandAttempts.some((attempt) => attempt.status === 'DONE'),
    commandAttempts,
  };
}

/** A decision that stands and whose Lane acknowledged the retirement: the finalist is eliminated at its rank. */
export function isEffectiveElimination(
  decision: Pick<FinalControlDecisionState, 'voided' | 'commandCompleted'>,
): boolean {
  return !decision.voided && decision.commandCompleted;
}
