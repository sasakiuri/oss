import { KeyedOperationQueue } from '@/main/shared-infra/operations/KeyedOperationQueue';
import type { RangeInterruptionCaseDto } from '@/shared/ipc/contracts';

import type { LaneCommandOutcome } from '@/shared/laneCommandOutcome';

import type {
  InterruptionCommand,
  InterruptionCommandResult,
  IRangeInterruptionCommandTransport,
} from '../domain/IRangeInterruptionCommandTransport';
import type { IRangeInterruptionRepository } from '../domain/IRangeInterruptionRepository';
import type { RangeInterruptionCase } from '../domain/RangeInterruptionCase';
import { pendingRangeCommandLaneIds } from '@/shared/rangeInterruptionCommands';
import { RANGE_OPERATIONS, type RangeCommandOperation } from '../domain/RangeInterruptionCommandBatch';
import { getRangeInterruptionState } from '../domain/RangeInterruptionEntry';
import type { AppliedLaneCommandEntryInput, RangeInterruptionService } from './RangeInterruptionService';
import { errorMessage } from './qualificationRecoveryPreconditions';

export interface ApplyLaneInterruptionCommandInput {
  readonly caseId: string;
  readonly competitionId: string;
  readonly operation: RangeCommandOperation;
  readonly officialName: string;
}

export interface ApplyRangeInterruptionCommandInput extends ApplyLaneInterruptionCommandInput {
  readonly targetLaneIds: readonly string[];
}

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
    private readonly repository: Pick<
      IRangeInterruptionRepository,
      'findCaseById' | 'findEntriesByCaseIds' | 'findCommandBatchesByCaseIds'
    >,
    private readonly ledger: Pick<
      RangeInterruptionService,
      'assertCommandAllowed' | 'appendEntry' | 'recordCommandBatch'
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
    const interruption = this.requireCase(input.caseId);
    const laneId = interruption.laneId;
    if (!laneId) throw new Error('This range interruption has no affected Lane');
    this.ledger.assertCommandAllowed({ ...input, scope: 'LANE' });
    const command = this.interruptionCommand(interruption, input.operation);
    const result = await this.transport.lane({
      ...command,
      competitionId: input.competitionId,
      laneId,
      interruptionId: interruption.id,
    });
    if (!result.success) {
      const failures = result.lanes
        .filter((lane) => lane.status !== 'done')
        .map((lane) => lane.error?.message ?? `${lane.laneId}: ${lane.status}`)
        .join('; ');
      throw new Error(failures || `Lane command ${result.action} was not acknowledged`);
    }
    const entry = this.appliedLaneCommandEntry(command, requireAcknowledgement(result, laneId));
    try {
      return await this.ledger.appendEntry({
        ...entry,
        caseId: interruption.id,
        officialName: input.officialName,
        commandId: result.commandId,
      });
    } catch (error) {
      throw new Error(`The Lane command succeeded, but its audit entry could not be recorded: ${errorMessage(error)}`);
    }
  }

  private async applyRangeCommandNow(input: ApplyRangeInterruptionCommandInput): Promise<RangeInterruptionCaseDto> {
    const interruption = this.requireCase(input.caseId);
    this.ledger.assertCommandAllowed({ ...input, scope: 'RANGE' });
    const command = this.interruptionCommand(interruption, input.operation);
    const batches = this.repository.findCommandBatchesByCaseIds([interruption.id]).get(interruption.id) ?? [];
    const result = await this.transport.range({
      ...command,
      competitionId: input.competitionId,
      laneIds: pendingRangeCommandLaneIds(batches, input),
      interruptionId: interruption.id,
    });
    const recorded = await this.ledger.recordCommandBatch({
      caseId: interruption.id,
      competitionId: input.competitionId,
      operation: input.operation,
      targetLaneIds: input.targetLaneIds,
      officialName: input.officialName,
      occurredAt: this.now().toISOString(),
      commands: result.commands.map((outcome) => ({
        commandId: outcome.commandId,
        action: outcome.action,
        lanes: outcome.lanes.map((lane) => ({
          laneId: lane.laneId,
          status: lane.status,
          ...(lane.error ? { error: lane.error } : {}),
          ...(lane.acknowledgedAt ? { acknowledgedAt: lane.acknowledgedAt } : {}),
        })),
      })),
    });
    const failed = result.commands.flatMap((outcome) => outcome.lanes).filter((lane) => lane.status !== 'done');
    if (failed.length > 0) {
      throw new Error(
        `The range command was recorded, but ${failed.length} Lane(s) still require retry: ${failed.map((lane) => lane.laneId).join(', ')}`,
      );
    }
    return recorded;
  }

  private requireCase(caseId: string): RangeInterruptionCase {
    const interruption = this.repository.findCaseById(caseId);
    if (!interruption) throw new Error(`Range interruption ${caseId} not found`);
    return interruption;
  }

  /** The Lane command of an operation; a resume carries the latest recorded time grant. */
  private interruptionCommand(
    interruption: RangeInterruptionCase,
    operation: RangeCommandOperation,
  ): InterruptionCommand {
    if (operation !== 'RESUME') return { operation };
    const entries = this.repository.findEntriesByCaseIds([interruption.id]).get(interruption.id) ?? [];
    const grant = getRangeInterruptionState(entries).grantEntry;
    if (!grant || grant.authorizedRemainingSeconds === null) {
      throw new Error('Record the authorized time grant before applying a resume');
    }
    return {
      operation,
      authorizedRemainingSeconds: grant.authorizedRemainingSeconds,
      unlimitedSightingShots: grant.unlimitedSightingShots === true,
    };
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
