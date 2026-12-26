import type { LaneCommandRecordStatus } from '@/shared/laneCommandOutcome';
import type {
  CreateFinalOperationRunPayload,
  ExecuteFinalOperationStepPayload,
  FinalOperationRunDto,
} from '@/shared/ipc/contracts';

import type {
  FinalResultDeclarationRequest,
  FinalScriptStepOutcome,
  IFinalOperationMqttPorts,
} from '../domain/IFinalOperationMqttPorts';
import type { ExecutableFinalStep, FinalOperationService } from './FinalOperationService';

/** The Final run operations bound to the live MQTT competition. */
export class LiveFinalOperationService {
  constructor(
    private readonly runs: Pick<FinalOperationService, 'create' | 'executeConfirmedStep' | 'recordExecution'>,
    private readonly mqtt: IFinalOperationMqttPorts,
  ) {}

  /** Creates the run of the MQTT competition with that competition's Final Rule Pack script. */
  async create(input: CreateFinalOperationRunPayload): Promise<FinalOperationRunDto> {
    const competitionTypeId = await this.mqtt.competitionTypeOf(input.competitionId);
    if (!competitionTypeId) throw new Error(`MQTT competition not found: ${input.competitionId}`);
    return this.runs.create({ ...input, competitionTypeId });
  }

  /**
   * Carries out the confirmed step on Lane and records the outcome as an execution attempt. Every failure after the
   * step is identified is recorded as an ERROR attempt before it is reported.
   */
  async executeStep(input: ExecuteFinalOperationStepPayload): Promise<FinalOperationRunDto> {
    return this.runs.executeConfirmedStep(input.runId, input.confirmationEntryId, (step) => this.dispatch(input, step));
  }

  private async dispatch(
    input: ExecuteFinalOperationStepPayload,
    executable: ExecutableFinalStep,
  ): Promise<FinalOperationRunDto> {
    const record = (status: LaneCommandRecordStatus, statement: string, commandId?: string) =>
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
      outcome = await this.mqtt.executeStep({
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
function executionRecordStatus(outcome: FinalScriptStepOutcome): LaneCommandRecordStatus {
  const failedLanes = outcome.command?.lanes.filter((lane) => lane.status !== 'done') ?? [];
  return outcome.success ? 'DONE' : failedLanes.every((lane) => lane.status === 'timeout') ? 'TIMEOUT' : 'ERROR';
}
