import { KeyedOperationQueue } from '@/main/shared-infra/operations/KeyedOperationQueue';
import type { RangeInterruptionCaseDto } from '@/shared/ipc/contracts';

import type { LaneCommandOutcome } from '@/shared/laneCommandOutcome';

import type {
  InterruptionCommand,
  InterruptionCommandResult,
  IRangeInterruptionCommandTransport,
} from '../domain/IRangeInterruptionCommandTransport';
import { RANGE_OPERATIONS } from '../domain/RangeInterruptionCommandBatch';
import type {
  AppliedLaneCommandEntryInput,
  ApplyLaneInterruptionCommandInput,
  ApplyRangeInterruptionCommandInput,
  RangeInterruptionService,
} from './RangeInterruptionService';
import { errorMessage } from './qualificationRecoveryPreconditions';

const LANE_COMMAND_RULE_REFERENCE = 'ISSF 6.10.9 / 6.11.3';

/**
 * Sends an interruption's Lane STOP, timer resume and MATCH resume, then records the Lane outcome in the
 * interruption ledger. A command is sent only when the ledger allows its entry; the resume carries the latest
 * recorded time grant.
 */
export class RangeInterruptionCommandService {
  /** Commands of one interruption run one at a time, so a repeated request reads the first outcome. */
  private readonly operations = new KeyedOperationQueue();

  constructor(
    private readonly ledger: Pick<
      RangeInterruptionService,
      'prepareLaneCommand' | 'prepareRangeCommand' | 'appendEntry' | 'recordCommandBatch'
    >,
    private readonly transport: IRangeInterruptionCommandTransport,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** Commands the interruption's affected Lane and records the acknowledged command as a ledger entry. */
  applyLaneCommand(input: ApplyLaneInterruptionCommandInput): Promise<RangeInterruptionCaseDto> {
    return this.operations.run([input.caseId], () => this.applyLaneCommandNow(input));
  }

  /**
   * Commands the intended Lanes that have not acknowledged the operation yet and records every Lane outcome as one
   * batch. Throws after recording when a Lane still requires a retry.
   */
  applyRangeCommand(input: ApplyRangeInterruptionCommandInput): Promise<RangeInterruptionCaseDto> {
    return this.operations.run([input.caseId], () => this.applyRangeCommandNow(input));
  }

  private async applyLaneCommandNow(input: ApplyLaneInterruptionCommandInput): Promise<RangeInterruptionCaseDto> {
    const command = this.ledger.prepareLaneCommand(input);
    const result = await this.transport.lane(command);
    if (!result.success) {
      const failures = result.lanes
        .filter((lane) => lane.status !== 'done')
        .map((lane) => lane.error?.message ?? `${lane.laneId}: ${lane.status}`)
        .join('; ');
      throw new Error(failures || `Lane command ${result.action} was not acknowledged`);
    }
    const entry = this.appliedLaneCommandEntry(command, requireAcknowledgement(result, command.laneId));
    try {
      return await this.ledger.appendEntry({
        ...entry,
        caseId: command.interruptionId,
        officialName: input.officialName,
        commandId: result.commandId,
      });
    } catch (error) {
      throw new Error(`The Lane command succeeded, but its audit entry could not be recorded: ${errorMessage(error)}`);
    }
  }

  private async applyRangeCommandNow(input: ApplyRangeInterruptionCommandInput): Promise<RangeInterruptionCaseDto> {
    const command = this.ledger.prepareRangeCommand(input);
    const result = await this.transport.range(command);
    const recorded = await this.ledger.recordCommandBatch({
      ...input,
      caseId: command.interruptionId,
      occurredAt: this.now().toISOString(),
      commands: result.commands,
    });
    const failed = result.commands.flatMap((outcome) => outcome.lanes).filter((lane) => lane.status !== 'done');
    if (failed.length > 0) {
      throw new Error(
        `The range command was recorded, but ${failed.length} Lane(s) still require retry: ${failed.map((lane) => lane.laneId).join(', ')}`,
      );
    }
    return recorded;
  }

  private appliedLaneCommandEntry(
    command: InterruptionCommand,
    acknowledgement: LaneCommandOutcome,
  ): Pick<AppliedLaneCommandEntryInput, 'type' | 'occurredAt' | 'statement' | 'ruleReference'> {
    switch (command.operation) {
      case 'PAUSE': {
        const remainingSeconds = numericData(acknowledgement.data, 'remainingSeconds');
        const totalSeconds = numericData(acknowledgement.data, 'totalSeconds');
        return {
          type: RANGE_OPERATIONS[command.operation].entry,
          occurredAt: dateData(acknowledgement.data, 'capturedAt') ?? this.now().toISOString(),
          statement: `Lane STOP acknowledged; timer captured at ${formatDuration(remainingSeconds)} remaining of ${formatDuration(totalSeconds)}.`,
          ruleReference: LANE_COMMAND_RULE_REFERENCE,
        };
      }
      case 'RESUME':
        return {
          type: RANGE_OPERATIONS[command.operation].entry,
          occurredAt: acknowledgement.acknowledgedAt ?? this.now().toISOString(),
          statement: `Authorized timer resumed at ${formatDuration(command.authorizedRemainingSeconds)} in ${command.unlimitedSightingShots ? 'SIGHTING' : 'MATCH'} mode.`,
          ruleReference: LANE_COMMAND_RULE_REFERENCE,
        };
      case 'MATCH_RESUME':
        return {
          type: RANGE_OPERATIONS[command.operation].entry,
          occurredAt: acknowledgement.acknowledgedAt ?? this.now().toISOString(),
          statement: 'MATCH fire resumed after the authorized unlimited sighting shots.',
          ruleReference: 'ISSF 6.10.9 / 6.11.3.2',
        };
    }
  }
}

function requireAcknowledgement(result: InterruptionCommandResult, laneId: string): LaneCommandOutcome {
  const lane = result.lanes.find((candidate) => candidate.laneId === laneId && candidate.status === 'done');
  if (!lane) throw new Error(`Lane ${laneId} did not return a completed acknowledgement`);
  return lane;
}

function numericData(data: LaneCommandOutcome['data'], key: string): number {
  const value = data?.[key];
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`Lane acknowledgement did not include a valid ${key}`);
  }
  return Math.round(value);
}

function dateData(data: LaneCommandOutcome['data'], key: string): string | null {
  const value = data?.[key];
  if (typeof value !== 'string' || !Number.isFinite(Date.parse(value))) return null;
  return new Date(value).toISOString();
}

/** Minutes and seconds, as the ledger statements show a Lane timer. */
function formatDuration(seconds: number): string {
  const safe = Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : 0;
  return `${Math.floor(safe / 60)}:${String(safe % 60).padStart(2, '0')}`;
}
