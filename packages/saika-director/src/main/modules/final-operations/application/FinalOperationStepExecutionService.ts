import type { ExecuteFinalOperationStepPayload, FinalOperationRunDto } from '@/shared/ipc/contracts';

import type {
  FinalResultDeclarationRequest,
  FinalScriptStepOutcome,
  IFinalScriptStepTransport,
} from '../domain/IFinalScriptStepTransport';
import type { ExecutableFinalStep, FinalOperationService } from './FinalOperationService';

/**
 * Carries out the confirmed step of a Final run on Lane and records the outcome as an execution attempt. Every
 * failure after the step is identified is recorded as an ERROR attempt before it is reported.
 */
export class FinalOperationStepExecutionService {
  constructor(
    private readonly runs: Pick<FinalOperationService, 'requireExecutableStep' | 'recordExecution'>,
    private readonly transport: IFinalScriptStepTransport,
  ) {}

  async execute(input: ExecuteFinalOperationStepPayload): Promise<FinalOperationRunDto> {
    const executable = this.runs.requireExecutableStep(input.runId, input.confirmationEntryId);
    const record = (status: 'DONE' | 'ERROR' | 'TIMEOUT', statement: string, commandId?: string) =>
      this.runs.recordExecution({
        runId: input.runId,
        confirmationEntryId: input.confirmationEntryId,
        status,
        ...(commandId ? { commandId } : {}),
        statement,
        officialName: input.officialName,
      });
    let outcome: FinalScriptStepOutcome;
    try {
      outcome = await this.transport.execute({
        competitionId: executable.competitionId,
        runId: input.runId,
        confirmationEntryId: input.confirmationEntryId,
        branch: executable.branch,
        iteration: executable.iteration,
        step: executable.step,
        eligibleLaneIds: executable.eligibleLaneIds,
        acknowledgedRequirementIds: input.acknowledgedRequirementIds ?? [],
        declaration: declarationRequest(executable, input.declarationConfirmation),
      });
    } catch (error) {
      record('ERROR', error instanceof Error ? error.message : String(error));
      throw error;
    }
    return record(executionRecordStatus(outcome), outcome.statement, outcome.command?.commandId);
  }
}

function declarationRequest(
  executable: ExecutableFinalStep,
  confirmation: ExecuteFinalOperationStepPayload['declarationConfirmation'],
): FinalResultDeclarationRequest | null {
  if (executable.step.effect.type !== 'DECLARE_RESULTS') {
    if (confirmation) throw new Error('Declaration confirmations are only valid for RESULTS ARE FINAL');
    return null;
  }
  if (!executable.eventId) throw new Error('RESULTS ARE FINAL requires the Final run to be linked to an event');
  if (!confirmation?.finalProtestsResolved || !confirmation.resultProcessConfirmed) {
    throw new Error('RESULTS ARE FINAL requires explicit protest and result-process confirmations');
  }
  return {
    eventId: executable.eventId,
    finalProtestsResolved: confirmation.finalProtestsResolved,
    resultProcessConfirmed: confirmation.resultProcessConfirmed,
    statement: executable.step.text,
    officialName: executable.confirmedBy,
  };
}

/** DONE on success; TIMEOUT when every failed Lane timed out (or no Lane failed); ERROR otherwise. */
function executionRecordStatus(outcome: FinalScriptStepOutcome): 'DONE' | 'TIMEOUT' | 'ERROR' {
  const failedLanes = outcome.command?.lanes.filter((lane) => lane.status !== 'done') ?? [];
  return outcome.success ? 'DONE' : failedLanes.every((lane) => lane.status === 'timeout') ? 'TIMEOUT' : 'ERROR';
}
