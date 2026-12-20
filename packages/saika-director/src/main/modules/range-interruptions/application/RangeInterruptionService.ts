import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type {
  AppendRangeInterruptionEntryPayload,
  CreateRangeInterruptionCasePayload,
  LinkCaseScopePayload,
  RangeInterruptionCaseDto,
  CaseScopePayload,
  RecordTargetRecoveryAssessmentPayload,
  RecordQualificationTimedTargetRecoveryDecisionPayload,
} from '@/shared/ipc/contracts';

import type { IQualificationRecoveryExecutionRepository } from '../domain/IQualificationRecoveryExecutionRepository';
import type { IQualificationRecoverySettlementRepository } from '../domain/IQualificationRecoverySettlementRepository';
import type {
  InterruptionCommand,
  InterruptionCommandResult,
  LaneInterruptionCommandInput,
  RangeInterruptionCommandInput,
} from '../domain/IRangeInterruptionCommandTransport';
import type { IRangeInterruptionRepository } from '../domain/IRangeInterruptionRepository';
import type { QualificationRecoveryExecutionRecord } from '../domain/QualificationRecoveryExecution';
import type { QualificationRecoverySettlementRecord } from '../domain/QualificationRecoverySettlement';
import {
  assertQualificationSeriesRecoveryApplies,
  qualificationTimedTargetContextFor,
} from '../domain/QualificationTimedTargetInterruptionContext';
import {
  assertQualificationRecoveryCarriedOut,
  QualificationTimedTargetRecoveryDecision,
} from '../domain/QualificationTimedTargetRecoveryDecision';
import { RangeInterruptionCase } from '../domain/RangeInterruptionCase';
import { pendingRangeCommandLaneIds } from '@/shared/rangeInterruptionCommands';
import {
  qualificationDecisionSupersessionBlock,
  qualificationTimedTargetEntryRefusal,
  rangeInterruptionChangeRefusal,
  rangeInterruptionTransitionRefusal,
} from '@/shared/rangeInterruptionLifecycle';
import {
  RangeInterruptionCommandBatch,
  type RangeCommandLaneOutcome,
  RANGE_OPERATIONS,
  type RangeCommandOperation,
} from '../domain/RangeInterruptionCommandBatch';
import {
  getRangeInterruptionState,
  RangeInterruptionEntry,
  type RangeInterruptionEntryType,
  type RangeInterruptionState,
} from '../domain/RangeInterruptionEntry';
import { recommendRangeInterruption } from '../domain/RangeInterruptionRecommendationPolicy';
import { assertUniqueCaseScopes, CaseScopeLink } from '@/main/domain/caseScope';
import { TargetRecoveryAssessment } from '../domain/TargetRecoveryAssessment';
import { assertCompetitionLinked } from './qualificationRecoveryPreconditions';
import { toRangeInterruptionCaseDto } from './RangeInterruptionDto';

/** A Lane STOP, timer resume or MATCH resume that the Lane acknowledged. */
export interface AppliedLaneCommandEntryInput {
  readonly caseId: string;
  readonly type: (typeof RANGE_OPERATIONS)[RangeCommandOperation]['entry'];
  readonly occurredAt: string;
  readonly statement: string;
  readonly officialName: string;
  readonly ruleReference: string;
  readonly commandId: string;
}

export interface ApplyLaneInterruptionCommandInput {
  readonly caseId: string;
  readonly competitionId: string;
  readonly operation: RangeCommandOperation;
  readonly officialName: string;
}

export interface ApplyRangeInterruptionCommandInput extends ApplyLaneInterruptionCommandInput {
  readonly targetLaneIds: readonly string[];
}

/** Every Lane outcome of one range command fan-out. */
export interface RangeCommandBatchInput extends ApplyRangeInterruptionCommandInput {
  readonly occurredAt: string;
  readonly commands: readonly Pick<InterruptionCommandResult, 'commandId' | 'action' | 'lanes'>[];
}

/** Coordinates the independent, append-only interruption ledger and recommendation policy. */
export class RangeInterruptionService {
  constructor(
    private readonly repository: IRangeInterruptionRepository,
    private readonly competitionTypes: CompetitionTypeRegistry,
    private readonly qualificationRecoveryExecutions: Pick<IQualificationRecoveryExecutionRepository, 'findByCaseIds'>,
    private readonly qualificationRecoverySettlements: Pick<
      IQualificationRecoverySettlementRepository,
      'findByCaseIds'
    >,
  ) {}

  async listAll(): Promise<RangeInterruptionCaseDto[]> {
    return this.projectCases(this.repository.findAllCases());
  }

  async listByScope(scope: CaseScopePayload): Promise<RangeInterruptionCaseDto[]> {
    return this.projectCases(this.repository.findCasesByScope(scope));
  }

  async getById(caseId: string): Promise<RangeInterruptionCaseDto> {
    return this.projectCases([this.requireCase(caseId)])[0]!;
  }

  async create(input: CreateRangeInterruptionCasePayload): Promise<RangeInterruptionCaseDto> {
    assertUniqueCaseScopes(input.scopes, 'Range interruption scopes must be unique');
    const { qualificationTimedTargetContext: requestedContext, ...caseInput } = input;
    const interruption = RangeInterruptionCase.create({
      ...caseInput,
      startedAt: new Date(input.startedAt),
      ...(requestedContext
        ? { qualificationTimedTargetContext: this.resolveQualificationTimedTargetContext(input, requestedContext) }
        : {}),
    });
    const scopes = input.scopes.map((scope) =>
      CaseScopeLink.create({
        caseId: interruption.id,
        ...scope,
        linkedBy: input.openedBy,
        note: 'Linked when the interruption record was opened',
      }),
    );
    this.repository.appendCase(interruption, scopes);
    return toRangeInterruptionCaseDto({
      interruption,
      scopes,
      entries: [],
      targetRecoveryAssessments: [],
      commandBatches: [],
      qualificationDecisions: [],
      qualificationExecutions: [],
      qualificationSettlements: [],
    });
  }

  private resolveQualificationTimedTargetContext(
    input: CreateRangeInterruptionCasePayload,
    requested: NonNullable<CreateRangeInterruptionCasePayload['qualificationTimedTargetContext']>,
  ) {
    assertQualificationSeriesRecoveryApplies(input);
    return qualificationTimedTargetContextFor(this.competitionTypes.get(requested.competitionTypeId), requested);
  }

  async linkScope(input: LinkCaseScopePayload): Promise<RangeInterruptionCaseDto> {
    this.requireChangeableCase(input.caseId, { allowClosed: true });
    const existing = this.repository.findScopesByCaseIds([input.caseId]).get(input.caseId) ?? [];
    if (existing.some((scope) => scope.scopeType === input.scope.scopeType && scope.scopeId === input.scope.scopeId)) {
      throw new Error('This scope is already linked to the range interruption');
    }
    this.repository.appendScope(
      CaseScopeLink.create({
        caseId: input.caseId,
        ...input.scope,
        linkedBy: input.linkedBy,
        note: input.note,
      }),
    );
    return this.getById(input.caseId);
  }

  async appendEntry(
    input: AppendRangeInterruptionEntryPayload | AppliedLaneCommandEntryInput,
  ): Promise<RangeInterruptionCaseDto> {
    const { interruption, state } = this.requireChangeableCase(input.caseId, {
      allowClosed: input.type === 'REOPENED' || input.type === 'VOID',
    });
    assertLaneCommandEntryAllowed(interruption, input.type);
    if (interruption.qualificationTimedTargetContext && input.type === 'CLOSED') {
      assertQualificationRecoveryCarriedOut(
        this.repository.findQualificationTimedTargetRecoveryDecisionsByCaseIds([input.caseId]).get(input.caseId) ?? [],
        this.qualificationExecutions(input.caseId),
        this.qualificationSettlements(input.caseId),
      );
    }
    refuse(rangeInterruptionTransitionRefusal(state, input.type));

    const occurredAt = new Date(input.occurredAt);
    const entry = RangeInterruptionEntry.create({
      ...input,
      occurredAt,
      ...(input.type === 'ENDED'
        ? {
            lostTimeSeconds: elapsedSeconds(interruption.startedAt, occurredAt),
            ruleReference: input.ruleReference ?? defaultRuleReference(interruption.cause),
          }
        : {}),
    });
    this.repository.appendEntry(entry);
    return this.getById(input.caseId);
  }

  prepareLaneCommand(input: ApplyLaneInterruptionCommandInput): LaneInterruptionCommandInput {
    const interruption = this.requireCase(input.caseId);
    const laneId = interruption.laneId;
    if (!laneId) throw new Error('This range interruption has no affected Lane');
    return {
      ...this.commandFor(interruption, input, 'LANE'),
      competitionId: input.competitionId,
      laneId,
      interruptionId: interruption.id,
    };
  }

  prepareRangeCommand(input: ApplyRangeInterruptionCommandInput): RangeInterruptionCommandInput {
    const interruption = this.requireCase(input.caseId);
    const command = this.commandFor(interruption, input, 'RANGE');
    if (unique(input.targetLaneIds).length === 0) {
      throw new Error('targetLaneIds must be a non-empty unique list');
    }
    const batches = this.repository.findCommandBatchesByCaseIds([interruption.id]).get(interruption.id) ?? [];
    const laneIds = pendingRangeCommandLaneIds(batches, input);
    if (laneIds.length === 0) {
      throw new Error(`All intended Lanes have already acknowledged range ${RANGE_OPERATIONS[input.operation].label}`);
    }
    return {
      ...command,
      competitionId: input.competitionId,
      laneIds,
      interruptionId: interruption.id,
    };
  }

  /** Validate the operation and use the grant from that same ledger state. Recheck on recording the reply. */
  private commandFor(
    interruption: RangeInterruptionCase,
    input: ApplyLaneInterruptionCommandInput,
    scope: 'LANE' | 'RANGE',
  ): InterruptionCommand {
    const { state } = this.changeableState(interruption.id, false);
    assertCompetitionLinked(this.repository, input.caseId, input.competitionId);
    const { operation } = input;
    const type = RANGE_OPERATIONS[operation].entry;
    if (scope === 'LANE') assertLaneCommandEntryAllowed(interruption, type);
    refuse(rangeInterruptionTransitionRefusal(state, type));
    if (operation !== 'RESUME') return { operation };
    const grant = state.grantEntry;
    if (!grant || grant.authorizedRemainingSeconds === null) {
      throw new Error('Record the authorized time grant before applying a resume');
    }
    return {
      operation,
      authorizedRemainingSeconds: grant.authorizedRemainingSeconds,
      unlimitedSightingShots: grant.unlimitedSightingShots === true,
    };
  }

  async recordTargetRecovery(input: RecordTargetRecoveryAssessmentPayload): Promise<RangeInterruptionCaseDto> {
    const { interruption, state } = this.requireChangeableCase(input.caseId);
    if (interruption.cause !== 'SINGLE_TARGET_FAILURE') {
      throw new Error('Target recovery assessments apply only to a single-target failure');
    }
    if (state.status !== 'ENDED') {
      throw new Error('End the interruption before recording the target recovery assessment');
    }
    const repairCompletedAt = input.repairCompletedAt ? new Date(input.repairCompletedAt) : undefined;
    if (repairCompletedAt && repairCompletedAt.getTime() < interruption.startedAt.getTime()) {
      throw new Error('Target repair cannot complete before the interruption starts');
    }
    if (input.movedToReserveFiringPoint && input.reserveFiringPointNumber === undefined) {
      throw new Error('Record the reserve firing point number when the athlete moved');
    }

    this.repository.appendTargetRecoveryAssessment(
      TargetRecoveryAssessment.create({
        ...input,
        repairCompletedAt,
        assessedAt: input.assessedAt ? new Date(input.assessedAt) : undefined,
      }),
    );
    return this.getById(input.caseId);
  }

  async recordQualificationTimedTargetRecoveryDecision(
    input: RecordQualificationTimedTargetRecoveryDecisionPayload,
  ): Promise<RangeInterruptionCaseDto> {
    const { interruption, state } = this.requireChangeableCase(input.caseId);
    if (!interruption.qualificationTimedTargetContext) {
      throw new Error('This interruption has no Qualification timed-target policy snapshot');
    }
    if (state.status !== 'ENDED') {
      throw new Error('End the interruption before recording a Qualification recovery decision');
    }
    if (state.endedEntry?.lostTimeSeconds === null || state.endedEntry === null) {
      throw new Error('The interruption has no measured lost time');
    }
    const recommendation = recommendRangeInterruption(interruption, state.endedEntry.lostTimeSeconds);
    if (recommendation.type !== 'QUALIFICATION_TIMED_TARGET') {
      throw new Error('A Qualification timed-target recommendation is unavailable');
    }

    const prior =
      this.repository.findQualificationTimedTargetRecoveryDecisionsByCaseIds([input.caseId]).get(input.caseId) ?? [];
    const latest = prior.at(-1) ?? null;
    if (latest && input.supersedesDecisionId !== latest.id) {
      throw new Error(`A new decision must supersede the latest decision ${latest.id}`);
    }
    if (!latest && input.supersedesDecisionId !== undefined) {
      throw new Error('The first recovery decision must not supersede another decision');
    }
    const supersessionBlock = latest
      ? qualificationDecisionSupersessionBlock(
          latest,
          this.qualificationExecutions(input.caseId),
          this.qualificationSettlements(input.caseId),
        )
      : null;
    if (supersessionBlock === 'ACTIVE_RUN') {
      throw new Error(
        'A Qualification recovery decision cannot be superseded while an execution remains active or requires adjudication',
      );
    }
    if (supersessionBlock === 'SETTLEMENT_REQUESTED') {
      throw new Error('A Qualification recovery decision cannot be superseded after settlement was requested');
    }

    validateAuthorizedRecoveryForContext(
      interruption.qualificationTimedTargetContext,
      input.authorizedRecovery.seriesRecovery,
    );

    const decidedAt = input.decidedAt ? new Date(input.decidedAt) : new Date();
    if (decidedAt.getTime() < state.endedEntry.occurredAt.getTime()) {
      throw new Error('A Qualification recovery decision cannot precede the end of the interruption');
    }
    this.repository.appendQualificationTimedTargetRecoveryDecision(
      QualificationTimedTargetRecoveryDecision.create({
        id: input.id,
        caseId: input.caseId,
        ...(input.supersedesDecisionId ? { supersedesDecisionId: input.supersedesDecisionId } : {}),
        recommendation,
        authorizedRecovery: input.authorizedRecovery,
        statement: input.statement,
        officialName: input.officialName,
        incidentReportReference: input.incidentReportReference,
        ruleReference: input.ruleReference,
        decidedAt,
      }),
    );
    return this.getById(input.caseId);
  }

  async recordCommandBatch(input: RangeCommandBatchInput): Promise<RangeInterruptionCaseDto> {
    const { state } = this.requireChangeableCase(input.caseId);
    const transitionType = RANGE_OPERATIONS[input.operation].entry;
    refuse(rangeInterruptionTransitionRefusal(state, transitionType));
    const outcomes: RangeCommandLaneOutcome[] = input.commands.flatMap((command) =>
      command.lanes.map((lane) => ({
        commandId: command.commandId,
        action: command.action,
        laneId: lane.laneId,
        status: lane.status,
        errorCode: lane.error?.code ?? null,
        errorMessage: lane.error?.message ?? null,
        acknowledgedAt: lane.acknowledgedAt || null,
      })),
    );
    const batch = RangeInterruptionCommandBatch.create({
      caseId: input.caseId,
      competitionId: input.competitionId,
      operation: input.operation,
      targetLaneIds: unique(input.targetLaneIds),
      outcomes,
      officialName: input.officialName,
      occurredAt: new Date(input.occurredAt),
    });

    const prior = this.repository.findCommandBatchesByCaseIds([input.caseId]).get(input.caseId) ?? [];
    const completed = pendingRangeCommandLaneIds([...prior, batch], batch).length === 0;
    const transitionEntry = completed
      ? RangeInterruptionEntry.create({
          caseId: input.caseId,
          type: transitionType,
          occurredAt: batch.occurredAt,
          statement: `Range ${RANGE_OPERATIONS[batch.operation].label} acknowledged by all ${batch.targetLaneIds.length} intended Lane(s); per-Lane outcomes are retained in batch ${batch.id}.`,
          officialName: batch.officialName,
          ruleReference: 'ISSF 6.10.9 / 6.11.3',
          commandId: batch.id,
        })
      : undefined;
    this.repository.appendCommandBatch(batch, transitionEntry);
    return this.getById(input.caseId);
  }

  private requireCase(caseId: string): RangeInterruptionCase {
    const interruption = this.repository.findCaseById(caseId);
    if (!interruption) throw new Error(`Range interruption ${caseId} not found`);
    return interruption;
  }

  private qualificationExecutions(caseId: string): QualificationRecoveryExecutionRecord[] {
    return this.qualificationRecoveryExecutions.findByCaseIds([caseId]).get(caseId) ?? [];
  }

  private qualificationSettlements(caseId: string): QualificationRecoverySettlementRecord[] {
    return this.qualificationRecoverySettlements.findByCaseIds([caseId]).get(caseId) ?? [];
  }

  private requireChangeableCase(
    caseId: string,
    options: { allowClosed?: boolean } = {},
  ): { interruption: RangeInterruptionCase; entries: RangeInterruptionEntry[]; state: RangeInterruptionState } {
    const interruption = this.requireCase(caseId);
    return { interruption, ...this.changeableState(caseId, options.allowClosed ?? false) };
  }

  private changeableState(caseId: string, allowClosed: boolean) {
    const entries = this.repository.findEntriesByCaseIds([caseId]).get(caseId) ?? [];
    const state = getRangeInterruptionState(entries);
    refuse(rangeInterruptionChangeRefusal(state.status, allowClosed));
    return { entries, state };
  }

  private projectCases(interruptions: readonly RangeInterruptionCase[]): RangeInterruptionCaseDto[] {
    const ids = interruptions.map((interruption) => interruption.id);
    const scopes = this.repository.findScopesByCaseIds(ids);
    const entries = this.repository.findEntriesByCaseIds(ids);
    const targetRecoveryAssessments = this.repository.findTargetRecoveryAssessmentsByCaseIds(ids);
    const commandBatches = this.repository.findCommandBatchesByCaseIds(ids);
    const qualificationDecisions = this.repository.findQualificationTimedTargetRecoveryDecisionsByCaseIds(ids);
    const qualificationExecutions = this.qualificationRecoveryExecutions.findByCaseIds(ids);
    const qualificationSettlements = this.qualificationRecoverySettlements.findByCaseIds(ids);
    return interruptions.map((interruption) =>
      toRangeInterruptionCaseDto({
        interruption,
        scopes: scopes.get(interruption.id) ?? [],
        entries: entries.get(interruption.id) ?? [],
        targetRecoveryAssessments: targetRecoveryAssessments.get(interruption.id) ?? [],
        commandBatches: commandBatches.get(interruption.id) ?? [],
        qualificationDecisions: qualificationDecisions.get(interruption.id) ?? [],
        qualificationExecutions: qualificationExecutions.get(interruption.id) ?? [],
        qualificationSettlements: qualificationSettlements.get(interruption.id) ?? [],
      }),
    );
  }
}

function refuse(refusal: string | null): void {
  if (refusal) throw new Error(refusal);
}

/** A Qualification timed-target interruption grants and resumes through its own decision and execution workflow. */
function assertLaneCommandEntryAllowed(interruption: RangeInterruptionCase, type: RangeInterruptionEntryType): void {
  if (interruption.qualificationTimedTargetContext) refuse(qualificationTimedTargetEntryRefusal(type));
}

function elapsedSeconds(startedAt: Date, endedAt: Date): number {
  const elapsedMs = endedAt.getTime() - startedAt.getTime();
  if (elapsedMs < 0) throw new Error('The interruption cannot end before it starts');
  return Math.ceil(elapsedMs / 1000);
}

function validateAuthorizedRecoveryForContext(
  context: NonNullable<RangeInterruptionCase['qualificationTimedTargetContext']>,
  recovery: QualificationTimedTargetRecoveryDecision['authorizedRecovery']['seriesRecovery'],
): void {
  if (recovery.treatment === 'KEEP_RECORDED_SERIES') {
    if (context.recordedShots !== context.seriesShotLimit) {
      throw new Error('KEEP_RECORDED_SERIES requires every series shot to be recorded');
    }
    return;
  }
  if (recovery.shotsToFire <= 0) {
    throw new Error('A series recovery must authorize at least one shot');
  }
  const creditedShots =
    recovery.treatment === 'ANNUL_AND_REPEAT' ? recovery.shotsToFire : context.recordedShots + recovery.shotsToFire;
  if (creditedShots !== context.seriesShotLimit) {
    throw new Error(
      `The authorized recovery credits ${creditedShots} shot(s), but the interrupted series requires ${context.seriesShotLimit}`,
    );
  }
}

function defaultRuleReference(cause: RangeInterruptionCase['cause']): string {
  if (cause === 'ALL_TARGET_FAILURE') return 'ISSF 6.10.9.1';
  if (cause === 'SINGLE_TARGET_FAILURE') return 'ISSF 6.10.9.2';
  return 'ISSF 6.11.3';
}

function unique(values: readonly string[]): string[] {
  const result = [...new Set(values)];
  if (result.length !== values.length) throw new Error('targetLaneIds must be unique');
  return result;
}
