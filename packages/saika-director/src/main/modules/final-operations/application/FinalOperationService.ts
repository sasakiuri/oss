import {
  awaitingMainCheckpoint,
  finalStepSelectionIssue,
  finalStepSkippable,
  officialSelectionCount,
  shootOffUnitTotalX10,
} from '@/shared/finalOperationRules';
import type { LaneCommandRecordStatus } from '@/shared/laneCommandOutcome';
import { projectShotResult, type RuleCommandScriptStep, type RulePackRegistry } from '@sasakiuri/saika-rules';

import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type {
  AbortFinalOperationRunPayload,
  CloseFinalOperationShootOffRoundPayload,
  ConfirmFinalOperationStepPayload,
  CreateFinalOperationRunPayload,
  FinalOperationRunDto,
  SkipFinalOperationStepPayload,
  StartFinalOperationShootOffPayload,
} from '@/shared/ipc/contracts';

import { projectFinalOperation, type FinalOperationProjection } from '../domain/FinalOperationProjector';
import { normalizeShootOffUnits } from '../domain/FinalOperationShootOffUnit';
import { inferShootOffShotsPerLane } from '../domain/FinalOperationShootOffFormat';
import type {
  FinalOperationEntry,
  FinalOperationStepFields,
  FinalOperationRun,
  IFinalOperationRepository,
} from '../domain/IFinalOperationRepository';
import { toFinalOperationRunDto } from './toFinalOperationRunDto';

export interface ObserveFinalShootOffShotInput {
  readonly runId: string;
  readonly competitionId: string;
  readonly iteration: number;
  readonly laneId: string;
  readonly shotId: string;
  readonly scoreX10: number;
  readonly x: number | null;
  readonly y: number | null;
  readonly firedAt: string;
  readonly observedAt?: string;
}

/** The outcome of one execution attempt of a confirmed Final step. */
export interface FinalOperationExecutionInput {
  readonly runId: string;
  readonly confirmationEntryId: string;
  readonly status: LaneCommandRecordStatus;
  readonly commandId?: string;
  readonly statement: string;
  readonly officialName: string;
}

/** The confirmed step a Final run awaits execution of, with the official who confirmed it. */
export interface ExecutableFinalStep {
  readonly competitionId: string;
  readonly eventId: string | null;
  readonly branch: 'MAIN' | 'SHOOT_OFF';
  readonly iteration: number;
  readonly step: RuleCommandScriptStep;
  readonly eligibleLaneIds: readonly string[];
  readonly confirmedBy: string;
}

export class FinalOperationService {
  private readonly executingRuns = new Set<string>();

  constructor(
    private readonly repository: IFinalOperationRepository,
    private readonly competitionTypes: CompetitionTypeRegistry,
    private readonly rulePacks: RulePackRegistry,
  ) {}

  getByCompetition(competitionId: string): FinalOperationRunDto | null {
    const run = this.repository.findLatestRunByCompetition(competitionId);
    return run ? this.readRun(run) : null;
  }

  /** Creates a run with the Final script of the competition type, which the caller takes from the competition. */
  create(input: CreateFinalOperationRunPayload & { readonly competitionTypeId: string }): FinalOperationRunDto {
    const previous = this.repository.findLatestRunByCompetition(input.competitionId);
    if (previous && this.project(previous).status === 'ACTIVE') {
      throw new Error(`Competition ${input.competitionId} already has an active Final run`);
    }
    const definition = this.competitionTypes.get(input.competitionTypeId);
    if (definition.config.name !== 'Final' || !definition.rulePackId) {
      throw new Error(`Competition type ${input.competitionTypeId} does not provide a versioned Final Rule Pack`);
    }
    const pack = this.rulePacks.getById(definition.rulePackId);
    const script = pack.capabilities.commands?.finalScript;
    if (!script) throw new Error(`Rule Pack ${pack.id} does not provide a Final command script`);

    const run: FinalOperationRun = {
      id: crypto.randomUUID(),
      competitionId: input.competitionId,
      eventId: input.eventId ?? null,
      competitionTypeId: input.competitionTypeId,
      rulePackId: pack.id,
      scriptVersion: script.version,
      script,
      scheduledStartAt: input.scheduledStartAt,
      createdBy: input.officialName.trim(),
      createdAt: new Date().toISOString(),
    };
    this.repository.insertRun(run);
    return this.readRun(run);
  }

  async executeConfirmedStep(
    runId: string,
    confirmationEntryId: string,
    execute: (step: ExecutableFinalStep) => Promise<FinalOperationRunDto>,
  ): Promise<FinalOperationRunDto> {
    this.assertIdle(runId);
    const step = this.requireExecutableStep(runId, confirmationEntryId);
    this.executingRuns.add(runId);
    try {
      return await execute(step);
    } finally {
      this.executingRuns.delete(runId);
    }
  }

  private assertIdle(runId: string): void {
    if (this.executingRuns.has(runId)) throw new Error('Final step execution is in progress');
  }

  /** The run's current step when it awaits execution under this confirmation. */
  requireExecutableStep(runId: string, confirmationEntryId: string): ExecutableFinalStep {
    const projection = this.requireActive(runId);
    const current = projection.currentStep;
    if (!current || current.status !== 'AWAITING_EXECUTION' || current.confirmationEntryId !== confirmationEntryId) {
      throw new Error(`Confirmation ${confirmationEntryId} is not the current executable Final step`);
    }
    const confirmation = projection.entries.find(
      (entry) => entry.id === confirmationEntryId && entry.entryType === 'STEP_CONFIRMED',
    );
    if (!confirmation) throw new Error(`Final confirmation ${confirmationEntryId} is unavailable`);
    return {
      competitionId: projection.run.competitionId,
      eventId: projection.run.eventId,
      branch: projection.currentBranch,
      iteration: projection.shootOff?.iteration ?? 0,
      step: current.step,
      eligibleLaneIds: [...current.eligibleLaneIds],
      confirmedBy: confirmation.officialName,
    };
  }

  confirmStep(input: ConfirmFinalOperationStepPayload): FinalOperationRunDto {
    const projection = this.requireActive(input.runId);
    const current = projection.currentStep;
    if (!current || current.status !== 'AWAITING_CONFIRMATION' || current.step.id !== input.stepId) {
      throw new Error(`Step ${input.stepId} is not awaiting confirmation`);
    }
    const branch = projection.currentBranch;
    const iteration = projection.shootOff?.iteration ?? 0;
    const submittedLaneIds = [...new Set(input.eligibleLaneIds ?? [])];
    const participantSelection =
      'participantSelection' in current.step.effect ? current.step.effect.participantSelection : null;
    if (
      branch === 'MAIN' &&
      submittedLaneIds.length > 0 &&
      participantSelection !== 'TIED_ONLY' &&
      participantSelection !== 'OFFICIAL_SELECTED'
    ) {
      throw new Error(`Non-targeted Final step ${input.stepId} cannot be restricted to selected Lanes`);
    }
    const eligibleLaneIds =
      branch === 'SHOOT_OFF' ? [...(projection.shootOff?.eligibleLaneIds ?? [])] : submittedLaneIds;
    const selectionIssue = finalStepSelectionIssue(current.step, eligibleLaneIds.length);
    if (selectionIssue === 'TIED_TOO_FEW')
      throw new Error('A tied-only Final step requires at least two eligible Lanes');
    if (selectionIssue === 'OFFICIAL_SELECTION_COUNT') {
      throw new Error(
        `Final step ${input.stepId} requires exactly ${officialSelectionCount(current.step) ?? 0} officially selected Lane(s)`,
      );
    }
    if (participantSelection === 'OFFICIAL_SELECTED') {
      assertNoRepeatedOfficialSelection(projection, current.step, eligibleLaneIds);
    }
    this.repository.appendEntry({
      ...stepEntry({
        runId: projection.run.id,
        branch,
        iteration,
        step: current.step,
        eligibleLaneIds,
        statement: input.statement?.trim() ?? '',
        officialName: input.officialName.trim(),
        recordedAt: input.recordedAt ?? new Date().toISOString(),
      }),
      entryType: 'STEP_CONFIRMED',
      metadata: null,
    });
    return this.readRun(projection.run);
  }

  recordExecution(input: FinalOperationExecutionInput): FinalOperationRunDto {
    const projection = this.requireActive(input.runId);
    const current = projection.currentStep;
    if (
      !current ||
      current.status !== 'AWAITING_EXECUTION' ||
      current.confirmationEntryId !== input.confirmationEntryId
    ) {
      throw new Error(`Confirmation ${input.confirmationEntryId} is not awaiting execution`);
    }
    this.repository.appendEntry({
      ...stepEntry({
        runId: projection.run.id,
        branch: projection.currentBranch,
        iteration: projection.shootOff?.iteration ?? 0,
        step: current.step,
        eligibleLaneIds: current.eligibleLaneIds,
        statement: input.statement.trim(),
        officialName: input.officialName.trim(),
        recordedAt: new Date().toISOString(),
      }),
      entryType: 'EXECUTION_RESULT',
      confirmationEntryId: input.confirmationEntryId,
      executionStatus: input.status,
      commandId: input.commandId ?? null,
      metadata: null,
    });
    return this.readRun(projection.run);
  }

  skipStep(input: SkipFinalOperationStepPayload): FinalOperationRunDto {
    const projection = this.requireActive(input.runId);
    const current = projection.currentStep;
    if (!current || current.status !== 'AWAITING_CONFIRMATION' || current.step.id !== input.stepId) {
      throw new Error(`Step ${input.stepId} is not awaiting confirmation`);
    }
    if (!finalStepSkippable(current.step)) {
      throw new Error(`Operational command step ${input.stepId} cannot be skipped`);
    }
    this.repository.appendEntry({
      ...stepEntry({
        runId: projection.run.id,
        branch: projection.currentBranch,
        iteration: projection.shootOff?.iteration ?? 0,
        step: current.step,
        eligibleLaneIds: projection.shootOff?.eligibleLaneIds ?? [],
        statement: input.reason.trim(),
        officialName: input.officialName.trim(),
        recordedAt: input.recordedAt ?? new Date().toISOString(),
      }),
      entryType: 'STEP_SKIPPED',
      metadata: null,
    });
    return this.readRun(projection.run);
  }

  startShootOff(input: StartFinalOperationShootOffPayload): FinalOperationRunDto {
    const projection = this.requireActive(input.runId);
    const current = projection.currentStep;
    if (!awaitingMainCheckpoint(projection.currentBranch, current) || current?.step.id !== input.checkpointStepId) {
      throw new Error(`Checkpoint ${input.checkpointStepId} is not ready for a shoot-off`);
    }
    const eligibleLaneIds = [...new Set(input.eligibleLaneIds)];
    if (eligibleLaneIds.length < 2) throw new Error('A shoot-off requires at least two eligible Lanes');
    const competitionType = this.competitionTypes.get(projection.run.competitionTypeId);
    if (competitionType.teamFormat === 'MIXED_PAIR' && !input.units) {
      throw new Error('A Mixed Team shoot-off requires explicit two-Lane scoring units');
    }
    const units = normalizeShootOffUnits(
      eligibleLaneIds,
      input.units,
      competitionType.teamFormat === 'MIXED_PAIR' ? 2 : undefined,
    );
    const previousStarts = projection.entries.filter((entry) => entry.entryType === 'SHOOT_OFF_STARTED');
    const iteration = Math.max(0, ...previousStarts.map((entry) => entry.iteration)) + 1;
    const shotsPerLane = inferShootOffShotsPerLane(projection.run.script.shootOff);
    this.repository.appendEntry({
      ...stepEntry({
        runId: projection.run.id,
        branch: 'SHOOT_OFF',
        iteration,
        step: current.step,
        eligibleLaneIds,
        statement: input.reason.trim(),
        officialName: input.officialName.trim(),
        recordedAt: input.recordedAt ?? new Date().toISOString(),
      }),
      entryType: 'SHOOT_OFF_STARTED',
      metadata: {
        checkpointStepId: current.step.id,
        shotsPerLane,
        units: units.map((unit) => ({ ...unit, laneIds: [...unit.laneIds] })),
      },
    });
    return this.readRun(projection.run);
  }

  observeShootOffShot(input: ObserveFinalShootOffShotInput): FinalOperationRunDto {
    const run = this.repository.findRunById(input.runId);
    if (!run) throw new Error(`Final run not found: ${input.runId}`);
    if (run.competitionId !== input.competitionId) {
      throw new Error(`Shoot-off shot competition does not match Final run ${input.runId}`);
    }
    const persistedShots = this.repository.findShootOffShotsByRun(input.runId);
    const replay = persistedShots.find((shot) => shot.shotId === input.shotId);
    if (replay) {
      if (replay.iteration !== input.iteration || replay.laneId !== input.laneId) {
        throw new Error(`Shoot-off shot ${input.shotId} was replayed with conflicting context`);
      }
      return toFinalOperationRunDto(
        projectFinalOperation(run, this.repository.findEntriesByRun(run.id), persistedShots),
      );
    }
    const projection = this.requireActive(input.runId);
    const shootOff = projection.shootOff;
    if (!shootOff || shootOff.iteration !== input.iteration || !shootOff.eligibleLaneIds.includes(input.laneId)) {
      throw new Error(`Lane ${input.laneId} is not eligible for shoot-off round ${input.iteration}`);
    }
    const firingOpened = shootOff.steps.some(
      (step) =>
        step.status === 'COMPLETED' &&
        (step.step.effect.type === 'OPEN_FIRING' || step.step.effect.type === 'RUN_TIMED_TARGET') &&
        step.step.effect.purpose === 'SHOOT_OFF',
    );
    if (!firingOpened) throw new Error(`Shoot-off round ${input.iteration} has not opened its firing window`);
    const laneShots = shootOff.shots.filter((shot) => shot.laneId === input.laneId);
    if (laneShots.some((shot) => shot.shotId === input.shotId)) return toFinalOperationRunDto(projection);
    if (laneShots.length >= shootOff.shotsPerLane) {
      throw new Error(
        `Lane ${input.laneId} already has ${shootOff.shotsPerLane} shot(s) in shoot-off round ${input.iteration}`,
      );
    }
    const competitionType = this.competitionTypes.get(projection.run.competitionTypeId);
    const result = projectShotResult(competitionType.resultProjection, input.scoreX10);
    this.repository.appendShootOffShot({
      id: crypto.randomUUID(),
      runId: projection.run.id,
      iteration: input.iteration,
      laneId: input.laneId,
      shotId: input.shotId,
      scoreX10: result.resultScoreX10,
      sourceScoreX10: result.sourceScoreX10,
      x: input.x,
      y: input.y,
      firedAt: input.firedAt,
      observedAt: input.observedAt ?? new Date().toISOString(),
    });
    return this.readRun(projection.run);
  }

  closeShootOffRound(input: CloseFinalOperationShootOffRoundPayload): FinalOperationRunDto {
    const projection = this.requireActive(input.runId);
    const shootOff = projection.shootOff;
    if (!shootOff || shootOff.status !== 'AWAITING_RESOLUTION') {
      throw new Error('The active shoot-off round has not completed its command script');
    }
    const shotsByLane = new Map(
      shootOff.eligibleLaneIds.map((laneId) => [laneId, shootOff.shots.filter((shot) => shot.laneId === laneId)]),
    );
    const missingLaneIds = shootOff.eligibleLaneIds.filter(
      (laneId) => (shotsByLane.get(laneId)?.length ?? 0) < shootOff.shotsPerLane,
    );
    if (missingLaneIds.length > 0) {
      throw new Error(
        `Shoot-off requires ${shootOff.shotsPerLane} shot(s) per Lane; incomplete Lane(s): ${missingLaneIds.join(', ')}`,
      );
    }
    const unitScores = shootOff.units.map((unit) => ({
      unitId: unit.unitId,
      label: unit.label,
      laneIds: [...unit.laneIds],
      scoreX10: shootOffUnitTotalX10(unit, shootOff.shots),
    }));
    const minimumScore = Math.min(...unitScores.map((unit) => unit.scoreX10));
    const lowestUnits = unitScores.filter((unit) => unit.scoreX10 === minimumScore);
    const eliminatedUnit = lowestUnits.length === 1 ? lowestUnits[0]! : null;
    const remainingTiedUnitIds = eliminatedUnit ? [] : lowestUnits.map((unit) => unit.unitId);
    const remainingTiedLaneIds = eliminatedUnit ? [] : lowestUnits.flatMap((unit) => unit.laneIds);
    const eliminatedLaneIds = eliminatedUnit ? [...eliminatedUnit.laneIds] : [];
    const eliminatedLaneId = eliminatedLaneIds.length === 1 ? eliminatedLaneIds[0]! : null;
    this.repository.appendEntry({
      ...stepEntry({
        runId: projection.run.id,
        branch: 'SHOOT_OFF',
        iteration: shootOff.iteration,
        step: projection.steps.find((step) => step.step.id === shootOff.checkpointStepId)!.step,
        eligibleLaneIds: shootOff.eligibleLaneIds,
        statement: input.statement.trim(),
        officialName: input.officialName.trim(),
        recordedAt: input.recordedAt ?? new Date().toISOString(),
      }),
      entryType: 'SHOOT_OFF_ROUND_CLOSED',
      metadata: {
        minimumScoreX10: minimumScore,
        eliminatedUnitId: eliminatedUnit?.unitId ?? null,
        eliminatedUnitLabel: eliminatedUnit?.label ?? null,
        eliminatedLaneIds,
        eliminatedLaneId,
        remainingTiedUnitIds,
        remainingTiedLaneIds: eliminatedLaneId ? [] : remainingTiedLaneIds,
        unitScores,
        shotsPerLane: shootOff.shotsPerLane,
        shots: shootOff.shots.map((shot) => ({
          laneId: shot.laneId,
          shotId: shot.shotId,
          scoreX10: shot.scoreX10,
          sourceScoreX10: shot.sourceScoreX10,
        })),
      },
    });
    return this.readRun(projection.run);
  }

  abort(input: AbortFinalOperationRunPayload): FinalOperationRunDto {
    this.assertIdle(input.runId);
    const projection = this.requireActive(input.runId);
    this.repository.appendEntry({
      id: crypto.randomUUID(),
      runId: projection.run.id,
      entryType: 'ABORTED',
      branch: projection.currentBranch,
      iteration: projection.shootOff?.iteration ?? 0,
      stepId: null,
      stepSnapshot: null,
      confirmationEntryId: null,
      executionStatus: null,
      commandId: null,
      eligibleLaneIds: [],
      statement: input.reason.trim(),
      officialName: input.officialName.trim(),
      recordedAt: input.recordedAt ?? new Date().toISOString(),
      metadata: null,
    });
    return this.readRun(projection.run);
  }

  private requireActive(runId: string): FinalOperationProjection {
    const run = this.repository.findRunById(runId);
    if (!run) throw new Error(`Final run not found: ${runId}`);
    const projection = this.project(run);
    if (projection.status !== 'ACTIVE') throw new Error(`Final run ${runId} is ${projection.status.toLowerCase()}`);
    return projection;
  }

  private readRun(run: FinalOperationRun): FinalOperationRunDto {
    return toFinalOperationRunDto(this.project(run));
  }

  private project(run: FinalOperationRun): FinalOperationProjection {
    return projectFinalOperation(
      run,
      this.repository.findEntriesByRun(run.id),
      this.repository.findShootOffShotsByRun(run.id),
    );
  }
}

interface StepEntryInput {
  readonly runId: string;
  readonly branch: FinalOperationEntry['branch'];
  readonly iteration: number;
  readonly step: NonNullable<FinalOperationEntry['stepSnapshot']>;
  readonly eligibleLaneIds: readonly string[];
  readonly statement: string;
  readonly officialName: string;
  readonly recordedAt: string;
}

/** The fields of an entry about one script step; the caller adds its type and metadata. */
function stepEntry(input: StepEntryInput): FinalOperationStepFields {
  return {
    id: crypto.randomUUID(),
    runId: input.runId,
    branch: input.branch,
    iteration: input.iteration,
    stepId: input.step.id,
    stepSnapshot: input.step,
    confirmationEntryId: null,
    executionStatus: null,
    commandId: null,
    eligibleLaneIds: [...input.eligibleLaneIds],
    statement: input.statement,
    officialName: input.officialName,
    recordedAt: input.recordedAt,
  };
}

function assertNoRepeatedOfficialSelection(
  projection: FinalOperationProjection,
  step: RuleCommandScriptStep,
  selectedLaneIds: readonly string[],
): void {
  const targetEffect = step.effect;
  if (targetEffect.type !== 'RUN_TIMED_TARGET' || !targetEffect.target) return;
  const target = targetEffect.target;
  const priorLaneIds = new Set(
    projection.entries
      .filter((entry) => {
        const effect = entry.stepSnapshot?.effect;
        return (
          entry.entryType === 'STEP_CONFIRMED' &&
          entry.branch === projection.currentBranch &&
          entry.iteration === (projection.shootOff?.iteration ?? 0) &&
          effect?.type === 'RUN_TIMED_TARGET' &&
          effect.participantSelection === 'OFFICIAL_SELECTED' &&
          effect.target !== undefined &&
          effect.purpose === targetEffect.purpose &&
          effect.target.stageId === target.stageId &&
          effect.target.stageIndex === target.stageIndex &&
          effect.target.seriesIndex === target.seriesIndex
        );
      })
      .flatMap((entry) => entry.eligibleLaneIds),
  );
  const repeated = selectedLaneIds.filter((laneId) => priorLaneIds.has(laneId));
  if (repeated.length > 0) {
    throw new Error(`Officially selected Lane(s) already fired in this series group: ${repeated.join(', ')}`);
  }
}
