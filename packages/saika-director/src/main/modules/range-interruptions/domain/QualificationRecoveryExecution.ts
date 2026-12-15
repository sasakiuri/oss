import {
  QualificationRecoveryFiringAuthorizationSchema,
  type QualificationRecoveryFiringAuthorizationPayload,
  type QualificationRecoveryShotPayload,
  type QualificationRecoveryStatePayload,
} from '@sasakiuri/saika-protocol/QualificationRecovery';
import { validDate, requiredText } from '@/main/domain/guards';

export type QualificationRecoveryExecutionPhase = QualificationRecoveryFiringAuthorizationPayload['phase'];
export type QualificationRecoveryExecutionStatus =
  | 'REQUESTED'
  | 'COMMAND_FAILED'
  | 'ACCEPTED'
  | 'RUNNING'
  | 'CANCELLING'
  | 'COMPLETED'
  | 'CANCELLED'
  | 'ADJUDICATING'
  | 'ADJUDICATION_FAILED'
  | 'ADJUDICATED';

export interface QualificationRecoveryCommandLaneResult {
  readonly laneId: string;
  readonly status: 'done' | 'error' | 'timeout';
  readonly error?: { readonly code: string; readonly message: string };
  readonly warning?: string;
  readonly acknowledgedAt?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

export interface QualificationRecoveryCommandResult {
  readonly commandId: string;
  readonly action:
    | 'start-qualification-recovery'
    | 'cancel-qualification-recovery'
    | 'apply-qualification-recovery'
    | 'settle-qualification-recovery';
  readonly success: boolean;
  readonly lanes: readonly QualificationRecoveryCommandLaneResult[];
}

export interface QualificationRecoveryExecutionStart {
  readonly runId: string;
  readonly caseId: string;
  readonly decisionId: string;
  readonly competitionId: string;
  readonly laneId: string;
  readonly phase: QualificationRecoveryExecutionPhase;
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly expectedMatchProgramId: string;
  readonly expectedSeriesShotLimit: number;
  readonly expectedRecordedShots: number;
  readonly authorization: QualificationRecoveryFiringAuthorizationPayload;
  readonly officialName: string;
  readonly decisionRuleReference: string;
  readonly decidedAt: Date;
  readonly requestedAt: Date;
}

export interface QualificationRecoveryAdjudicationRequest {
  readonly appliedBy: string;
  readonly statement: string;
  readonly appliedAt: string;
}

/** The payload each execution event type keeps. */
export interface QualificationRecoveryExecutionEventPayloads {
  readonly START_RESULT: { readonly command: QualificationRecoveryCommandResult };
  readonly START_ERROR: { readonly error: string };
  readonly LANE_STATE: { readonly state: QualificationRecoveryStatePayload };
  readonly LANE_STATE_REJECTED: { readonly state: QualificationRecoveryStatePayload; readonly reason: string };
  readonly SHOT: { readonly shot: QualificationRecoveryShotPayload };
  readonly SHOT_REJECTED: { readonly shot: QualificationRecoveryShotPayload; readonly reason: string };
  readonly CANCEL_REQUESTED: { readonly reason: string };
  readonly CANCEL_RESULT: { readonly command: QualificationRecoveryCommandResult };
  readonly CANCEL_ERROR: { readonly error: string };
  readonly ADJUDICATION_REQUESTED: { readonly adjudication: QualificationRecoveryAdjudicationRequest };
  readonly ADJUDICATION_RESULT: { readonly command: QualificationRecoveryCommandResult };
  readonly ADJUDICATION_ERROR: { readonly error: string };
}

export type QualificationRecoveryExecutionEventType = keyof QualificationRecoveryExecutionEventPayloads;

/** An event type with its payload. */
export type QualificationRecoveryExecutionEventBody = {
  readonly [T in QualificationRecoveryExecutionEventType]: {
    readonly type: T;
    readonly payload: QualificationRecoveryExecutionEventPayloads[T];
  };
}[QualificationRecoveryExecutionEventType];

export type QualificationRecoveryExecutionEvent = QualificationRecoveryExecutionEventBody & {
  readonly id: string;
  readonly eventKey: string;
  readonly runId: string;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
};

export interface QualificationRecoveryExecutionRecord extends QualificationRecoveryExecutionStart {
  readonly status: QualificationRecoveryExecutionStatus;
  readonly latestLaneState: QualificationRecoveryStatePayload | null;
  readonly shots: readonly QualificationRecoveryShotPayload[];
  readonly events: readonly QualificationRecoveryExecutionEvent[];
}

/** True while a run for the decision is still active or awaits adjudication, so the decision must stand. */
export function blocksDecisionSupersession(execution: QualificationRecoveryExecutionRecord): boolean {
  if (execution.status === 'CANCELLED') return false;
  return execution.phase !== 'EXTRA_SIGHTING' || execution.status !== 'COMPLETED';
}

export function createQualificationRecoveryExecutionStart(
  input: QualificationRecoveryExecutionStart,
): QualificationRecoveryExecutionStart {
  const authorization = QualificationRecoveryFiringAuthorizationSchema.parse(input.authorization);
  if (authorization.phase !== input.phase) throw new Error('Recovery execution phase must match its authorization');
  requiredText(input.runId, 'runId');
  requiredText(input.caseId, 'caseId');
  requiredText(input.decisionId, 'decisionId');
  requiredText(input.competitionId, 'competitionId');
  requiredText(input.laneId, 'laneId');
  nonNegativeInteger(input.stageIndex, 'stageIndex');
  nonNegativeInteger(input.seriesIndex, 'seriesIndex');
  requiredText(input.expectedMatchProgramId, 'expectedMatchProgramId');
  positiveInteger(input.expectedSeriesShotLimit, 'expectedSeriesShotLimit');
  nonNegativeInteger(input.expectedRecordedShots, 'expectedRecordedShots');
  if (input.expectedRecordedShots > input.expectedSeriesShotLimit) {
    throw new Error('expectedRecordedShots must not exceed expectedSeriesShotLimit');
  }
  requiredText(input.officialName, 'officialName');
  requiredText(input.decisionRuleReference, 'decisionRuleReference');
  const decidedAt = validDate(input.decidedAt, 'decidedAt');
  const requestedAt = validDate(input.requestedAt, 'requestedAt');
  if (requestedAt.getTime() < decidedAt.getTime()) {
    throw new Error('A recovery execution cannot be requested before its official decision');
  }
  return deepFreeze({ ...input, authorization, decidedAt, requestedAt });
}

export function createQualificationRecoveryExecutionEvent(
  input: QualificationRecoveryExecutionEvent,
): QualificationRecoveryExecutionEvent {
  requiredText(input.id, 'id');
  requiredText(input.eventKey, 'eventKey');
  requiredText(input.runId, 'runId');
  const occurredAt = validDate(input.occurredAt, 'occurredAt');
  const recordedAt = validDate(input.recordedAt, 'recordedAt');
  return deepFreeze({ ...withClonedPayload(input), occurredAt, recordedAt });
}

export function createQualificationRecoveryExecutionRecord(
  start: QualificationRecoveryExecutionStart,
  sourceEvents: readonly QualificationRecoveryExecutionEvent[],
): QualificationRecoveryExecutionRecord {
  const validatedStart = createQualificationRecoveryExecutionStart(start);
  const events = sourceEvents.map(createQualificationRecoveryExecutionEvent);
  if (events.some((event) => event.runId !== start.runId)) {
    throw new Error(`Qualification recovery execution ${start.runId} contains an event for another run`);
  }
  const latestLaneState = events
    .flatMap((event) => (event.type === 'LANE_STATE' ? [event.payload] : []))
    .sort((left, right) => Date.parse(left.state.publishedAt) - Date.parse(right.state.publishedAt))
    .at(-1);
  const shots = events
    .flatMap((event) => (event.type === 'SHOT' ? [event.payload.shot] : []))
    .sort(
      (left, right) => Date.parse(left.firedAt) - Date.parse(right.firedAt) || left.shotId.localeCompare(right.shotId),
    );
  const latestStartOutcome = [...events]
    .reverse()
    .find(
      (event): event is EventOf<'START_RESULT' | 'START_ERROR'> =>
        event.type === 'START_RESULT' || event.type === 'START_ERROR',
    );
  const latestCancellationOutcome = [...events]
    .reverse()
    .find(
      (event): event is EventOf<'CANCEL_REQUESTED' | 'CANCEL_RESULT' | 'CANCEL_ERROR'> =>
        event.type === 'CANCEL_REQUESTED' || event.type === 'CANCEL_RESULT' || event.type === 'CANCEL_ERROR',
    );
  const cancellationPending =
    latestCancellationOutcome?.type === 'CANCEL_REQUESTED' ||
    (latestCancellationOutcome?.type === 'CANCEL_RESULT' &&
      commandAccepted(
        latestCancellationOutcome.payload.command,
        validatedStart.laneId,
        'cancel-qualification-recovery',
      ));
  const latestAdjudicationOutcome = [...events]
    .reverse()
    .find(
      (event): event is EventOf<'ADJUDICATION_REQUESTED' | 'ADJUDICATION_RESULT' | 'ADJUDICATION_ERROR'> =>
        event.type === 'ADJUDICATION_REQUESTED' ||
        event.type === 'ADJUDICATION_RESULT' ||
        event.type === 'ADJUDICATION_ERROR',
    );
  const adjudicationAccepted = events.some(
    (event) =>
      event.type === 'ADJUDICATION_RESULT' &&
      commandAccepted(event.payload.command, validatedStart.laneId, 'apply-qualification-recovery'),
  );
  const status = executionStatus(
    validatedStart.laneId,
    latestLaneState?.state,
    latestStartOutcome,
    cancellationPending,
    adjudicationAccepted,
    latestAdjudicationOutcome,
  );
  return deepFreeze({
    ...validatedStart,
    status,
    latestLaneState: latestLaneState?.state ?? null,
    shots,
    events,
  });
}

function executionStatus(
  laneId: string,
  state: QualificationRecoveryStatePayload | undefined,
  startOutcome: EventOf<'START_RESULT' | 'START_ERROR'> | undefined,
  cancellationRequested: boolean,
  adjudicationAccepted: boolean,
  adjudicationOutcome: EventOf<'ADJUDICATION_REQUESTED' | 'ADJUDICATION_RESULT' | 'ADJUDICATION_ERROR'> | undefined,
): QualificationRecoveryExecutionStatus {
  if (adjudicationAccepted) return 'ADJUDICATED';
  if (adjudicationOutcome?.type === 'ADJUDICATION_REQUESTED') return 'ADJUDICATING';
  if (adjudicationOutcome?.type === 'ADJUDICATION_ERROR') return 'ADJUDICATION_FAILED';
  if (adjudicationOutcome?.type === 'ADJUDICATION_RESULT') {
    return commandAccepted(adjudicationOutcome.payload.command, laneId, 'apply-qualification-recovery')
      ? 'ADJUDICATED'
      : 'ADJUDICATION_FAILED';
  }
  if (state?.status === 'RUNNING') return cancellationRequested ? 'CANCELLING' : 'RUNNING';
  if (state?.status === 'COMPLETED') return 'COMPLETED';
  if (state?.status === 'CANCELLED') return 'CANCELLED';
  if (cancellationRequested) return 'CANCELLING';
  if (!startOutcome) return 'REQUESTED';
  if (startOutcome.type === 'START_ERROR') return 'COMMAND_FAILED';
  return commandAccepted(startOutcome.payload.command, laneId, 'start-qualification-recovery')
    ? 'ACCEPTED'
    : 'COMMAND_FAILED';
}

function commandAccepted(
  command: QualificationRecoveryCommandResult,
  laneId: string,
  action: QualificationRecoveryCommandResult['action'],
): boolean {
  return (
    command.action === action &&
    command.success &&
    command.lanes.some((lane) => lane.laneId === laneId && lane.status === 'done')
  );
}

type EventOf<T extends QualificationRecoveryExecutionEventType> = Extract<
  QualificationRecoveryExecutionEvent,
  { readonly type: T }
>;

function withClonedPayload<E extends { readonly payload: unknown }>(event: E): E {
  return { ...event, payload: clone(event.payload) };
}

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const nested of Object.values(value)) deepFreeze(nested);
  }
  return value;
}

function positiveInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value <= 0) throw new Error(`${name} must be a positive integer`);
}

function nonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be a non-negative integer`);
}
