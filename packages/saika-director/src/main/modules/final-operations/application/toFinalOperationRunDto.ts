// SPDX-License-Identifier: Apache-2.0
import type { FinalOperationRunDto, FinalOperationShootOffOutcomeDto } from '@/shared/ipc/contracts';
import type { ShootOffRoundClosedMetadata, ShootOffStartedMetadata } from '../domain/FinalOperationEntryMetadata';
import type {
  FinalOperationProjection,
  FinalOperationShootOffProjection,
  FinalOperationStepProjection,
} from '../domain/FinalOperationProjector';
import type { FinalOperationShootOffUnit } from '../domain/FinalOperationShootOffUnit';
import type { FinalOperationEntry, FinalOperationShootOffShot } from '../domain/IFinalOperationRepository';

/** Keep per-entry step snapshots and redundant run IDs inside the ledger. */
export function toFinalOperationRunDto(projection: FinalOperationProjection): FinalOperationRunDto {
  return {
    id: projection.run.id,
    competitionId: projection.run.competitionId,
    eventId: projection.run.eventId,
    competitionTypeId: projection.run.competitionTypeId,
    rulePackId: projection.run.rulePackId,
    scriptVersion: projection.run.scriptVersion,
    scriptSource: projection.run.script.source ? { ...projection.run.script.source } : null,
    scheduledStartAt: projection.run.scheduledStartAt,
    createdBy: projection.run.createdBy,
    createdAt: projection.run.createdAt,
    status: projection.status,
    currentBranch: projection.currentBranch,
    currentStep: projection.currentStep ? toStepDto(projection.currentStep) : null,
    steps: projection.steps.map(toStepDto),
    shootOff: projection.shootOff ? toShootOffDto(projection.shootOff) : null,
    shootOffShots: projection.shootOffShots.map(toShootOffShotDto),
    entries: projection.entries.map(toEntryDto),
  };
}

function toShootOffDto(round: FinalOperationShootOffProjection): NonNullable<FinalOperationRunDto['shootOff']> {
  return {
    iteration: round.iteration,
    checkpointStepId: round.checkpointStepId,
    eligibleLaneIds: [...round.eligibleLaneIds],
    units: round.units.map(copyScoringUnit),
    shotsPerLane: round.shotsPerLane,
    status: round.status,
    steps: round.steps.map(toStepDto),
    currentStep: round.currentStep ? toStepDto(round.currentStep) : null,
    shots: round.shots.map(toShootOffShotDto),
  };
}

function copyScoringUnit<T extends FinalOperationShootOffUnit>(unit: T) {
  return { ...unit, laneIds: [...unit.laneIds] };
}

function toEntryDto(entry: FinalOperationEntry): FinalOperationRunDto['entries'][number] {
  const fields = {
    id: entry.id,
    branch: entry.branch,
    iteration: entry.iteration,
    stepId: entry.stepId,
    confirmationEntryId: entry.confirmationEntryId,
    executionStatus: entry.executionStatus,
    commandId: entry.commandId,
    eligibleLaneIds: [...entry.eligibleLaneIds],
    statement: entry.statement,
    officialName: entry.officialName,
    recordedAt: entry.recordedAt,
  };
  switch (entry.entryType) {
    case 'SHOOT_OFF_STARTED':
      return {
        ...fields,
        entryType: entry.entryType,
        metadata: entry.metadata && toStartedMetadataDto(entry.metadata),
      };
    case 'SHOOT_OFF_ROUND_CLOSED':
      return { ...fields, entryType: entry.entryType, metadata: entry.metadata && toOutcomeDto(entry.metadata) };
    default:
      return { ...fields, entryType: entry.entryType, metadata: null };
  }
}

function toStartedMetadataDto({ units, ...metadata }: ShootOffStartedMetadata) {
  return { ...metadata, ...(units ? { units: units.map(copyScoringUnit) } : {}) };
}

function toOutcomeDto({ shots, ...metadata }: ShootOffRoundClosedMetadata): FinalOperationShootOffOutcomeDto {
  return {
    ...metadata,
    eliminatedLaneIds: [...metadata.eliminatedLaneIds],
    remainingTiedUnitIds: [...metadata.remainingTiedUnitIds],
    remainingTiedLaneIds: [...metadata.remainingTiedLaneIds],
    unitScores: metadata.unitScores.map(copyScoringUnit),
    ...(shots ? { shots: shots.map((shot) => ({ ...shot })) } : {}),
  };
}

function toStepDto(step: FinalOperationStepProjection): FinalOperationRunDto['steps'][number] {
  return {
    step: step.step,
    status: step.status,
    confirmationEntryId: step.confirmationEntryId,
    eligibleLaneIds: [...step.eligibleLaneIds],
    executionAttempts: step.executionAttempts.map((entry) => ({
      id: entry.id,
      status: entry.executionStatus,
      commandId: entry.commandId,
      statement: entry.statement,
      officialName: entry.officialName,
      recordedAt: entry.recordedAt,
    })),
    scheduledFor: step.scheduledFor,
  };
}

function toShootOffShotDto(shot: FinalOperationShootOffShot): FinalOperationRunDto['shootOffShots'][number] {
  return {
    id: shot.id,
    iteration: shot.iteration,
    laneId: shot.laneId,
    shotId: shot.shotId,
    scoreX10: shot.scoreX10,
    sourceScoreX10: shot.sourceScoreX10,
    x: shot.x,
    y: shot.y,
    firedAt: shot.firedAt,
    observedAt: shot.observedAt,
  };
}
