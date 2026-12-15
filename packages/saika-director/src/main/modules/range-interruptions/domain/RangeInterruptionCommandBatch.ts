import { requiredText, validDate } from '@/main/domain/guards';
import { RANGE_COMMAND_OPERATIONS } from '@/shared/ipc/contracts/rangeInterruptions.contract';

export type RangeCommandOperation = (typeof RANGE_COMMAND_OPERATIONS)[number];

export interface RangeCommandLaneOutcome {
  commandId: string;
  action: 'pause-timer' | 'resume-timer' | 'resume-match';
  laneId: string;
  status: 'done' | 'error' | 'timeout';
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

/** One fan-out attempt, including every per-Lane acknowledgement and failure. */
export class RangeInterruptionCommandBatch {
  private constructor(
    readonly id: string,
    readonly caseId: string,
    readonly competitionId: string,
    readonly operation: RangeCommandOperation,
    readonly targetLaneIds: readonly string[],
    readonly outcomes: readonly RangeCommandLaneOutcome[],
    readonly success: boolean,
    readonly officialName: string,
    readonly occurredAt: Date,
    readonly recordedAt: Date,
  ) {
    Object.freeze(this.targetLaneIds);
    Object.freeze(this.outcomes);
    Object.freeze(this);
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
    const expectedAction = actionFor(props.operation);
    const outcomes = props.outcomes.map((outcome) => {
      if (outcome.action !== expectedAction) throw new Error(`${props.operation} requires ${expectedAction} outcomes`);
      if (!['done', 'error', 'timeout'].includes(outcome.status)) throw new Error('outcome status is invalid');
      return Object.freeze({
        ...outcome,
        commandId: requiredText(outcome.commandId, 'commandId'),
        laneId: requiredText(outcome.laneId, 'laneId'),
      });
    });
    const occurredAt = validDate(props.occurredAt, 'occurredAt');
    const recordedAt = validDate(props.recordedAt ?? new Date(), 'recordedAt');
    return new RangeInterruptionCommandBatch(
      props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      requiredText(props.caseId, 'caseId'),
      requiredText(props.competitionId, 'competitionId'),
      props.operation,
      targetLaneIds,
      outcomes,
      outcomes.every((outcome) => outcome.status === 'done'),
      requiredText(props.officialName, 'officialName'),
      occurredAt,
      recordedAt,
    );
  }

  static reconstruct(
    props: RangeInterruptionCommandBatchProps & { id: string; recordedAt: Date },
  ): RangeInterruptionCommandBatch {
    return RangeInterruptionCommandBatch.create(props);
  }
}

/** The operation, competition and intended Lanes that make range batches retries of one another. */
export interface RangeCommandScope {
  readonly operation: RangeCommandOperation;
  readonly competitionId: string;
  readonly targetLaneIds: readonly string[];
}

/** The latest outcome of each Lane over the batches of one range command scope, in recording order. */
export function latestRangeCommandOutcomes(
  batches: readonly RangeInterruptionCommandBatch[],
  scope: RangeCommandScope,
): Map<string, RangeCommandLaneOutcome> {
  const latest = new Map<string, RangeCommandLaneOutcome>();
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

/** The intended Lanes whose latest outcome in the scope is not an acknowledgement. */
export function pendingRangeCommandLaneIds(
  batches: readonly RangeInterruptionCommandBatch[],
  scope: RangeCommandScope,
): string[] {
  const latest = latestRangeCommandOutcomes(batches, scope);
  return scope.targetLaneIds.filter((laneId) => latest.get(laneId)?.status !== 'done');
}

function sameLaneSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value) => b.includes(value));
}

function actionFor(operation: RangeCommandOperation): RangeCommandLaneOutcome['action'] {
  if (operation === 'PAUSE') return 'pause-timer';
  if (operation === 'RESUME') return 'resume-timer';
  return 'resume-match';
}
