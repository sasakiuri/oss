import { LANE_COMMAND_STATUSES, type LaneCommandStatus } from '@/shared/laneCommandOutcome';
import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, validDate } from '@/main/domain/guards';
import { RANGE_COMMAND_OPERATIONS } from '@/shared/ipc/contracts/rangeInterruptions.contract';

export type RangeCommandOperation = (typeof RANGE_COMMAND_OPERATIONS)[number];

export interface RangeCommandLaneOutcome {
  commandId: string;
  action: 'pause-timer' | 'resume-timer' | 'resume-match';
  laneId: string;
  status: LaneCommandStatus;
  errorCode: string | null;
  errorMessage: string | null;
  acknowledgedAt: string | null;
}

export interface RangeInterruptionCommandBatchProps {
  id?: string;
  caseId: string;
  competitionId: string;
  operation: RangeCommandOperation;
  targetLaneIds: readonly string[];
  outcomes: readonly RangeCommandLaneOutcome[];
  officialName: string;
  occurredAt: Date;
  recordedAt?: Date;
}

/** The recorded fields of a range command batch. */
interface RangeInterruptionCommandBatchFields {
  readonly id: string;
  readonly caseId: string;
  readonly competitionId: string;
  readonly operation: RangeCommandOperation;
  readonly targetLaneIds: readonly string[];
  readonly outcomes: readonly RangeCommandLaneOutcome[];
  readonly success: boolean;
  readonly officialName: string;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

/** One fan-out attempt, including every per-Lane acknowledgement and failure. */
export class RangeInterruptionCommandBatch extends frozenRecord<RangeInterruptionCommandBatchFields>() {
  private constructor(fields: RangeInterruptionCommandBatchFields) {
    super({
      ...fields,
      targetLaneIds: Object.freeze(fields.targetLaneIds),
      outcomes: Object.freeze(fields.outcomes),
    });
  }

  static create(props: RangeInterruptionCommandBatchProps): RangeInterruptionCommandBatch {
    if (!RANGE_COMMAND_OPERATIONS.includes(props.operation)) throw new Error('operation is invalid');
    if (props.outcomes.length === 0) throw new Error('A range command batch must retain at least one Lane outcome');
    const targetLaneIds = props.targetLaneIds.map((laneId) => requiredText(laneId, 'targetLaneId'));
    if (targetLaneIds.length === 0 || new Set(targetLaneIds).size !== targetLaneIds.length) {
      throw new Error('targetLaneIds must be a non-empty unique list');
    }
    const laneIds = props.outcomes.map((outcome) => requiredText(outcome.laneId, 'laneId'));
    if (new Set(laneIds).size !== laneIds.length) throw new Error('A range command batch cannot repeat a Lane');
    if (laneIds.some((laneId) => !targetLaneIds.includes(laneId))) {
      throw new Error('Every command outcome must belong to the intended range Lane set');
    }
    const expectedAction = RANGE_OPERATIONS[props.operation].action;
    const outcomes = props.outcomes.map((outcome) => {
      if (outcome.action !== expectedAction) throw new Error(`${props.operation} requires ${expectedAction} outcomes`);
      if (!LANE_COMMAND_STATUSES.includes(outcome.status)) throw new Error('outcome status is invalid');
      return Object.freeze({
        ...outcome,
        commandId: requiredText(outcome.commandId, 'commandId'),
        laneId: requiredText(outcome.laneId, 'laneId'),
      });
    });
    const occurredAt = validDate(props.occurredAt, 'occurredAt');
    const recordedAt = validDate(props.recordedAt ?? new Date(), 'recordedAt');
    return new RangeInterruptionCommandBatch({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      competitionId: requiredText(props.competitionId, 'competitionId'),
      operation: props.operation,
      targetLaneIds,
      outcomes,
      success: outcomes.every((outcome) => outcome.status === 'done'),
      officialName: requiredText(props.officialName, 'officialName'),
      occurredAt,
      recordedAt,
    });
  }

  static reconstruct(
    props: RangeInterruptionCommandBatchProps & { id: string; recordedAt: Date },
  ): RangeInterruptionCommandBatch {
    return RangeInterruptionCommandBatch.create(props);
  }
}

export const RANGE_OPERATIONS = {
  PAUSE: { action: 'pause-timer', entry: 'PAUSE_APPLIED', label: 'STOP' },
  RESUME: { action: 'resume-timer', entry: 'RESUME_APPLIED', label: 'timer resume' },
  MATCH_RESUME: { action: 'resume-match', entry: 'MATCH_RESUMED', label: 'MATCH resume' },
} as const satisfies Record<
  RangeCommandOperation,
  {
    action: RangeCommandLaneOutcome['action'];
    entry: 'PAUSE_APPLIED' | 'RESUME_APPLIED' | 'MATCH_RESUMED';
    label: string;
  }
>;
