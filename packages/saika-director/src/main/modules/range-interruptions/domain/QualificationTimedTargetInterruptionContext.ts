import type { QualificationRecoveryPosition } from '@/main/domain/qualificationRecoveryPosition';
import { qualificationRecoveryRefusal } from '@/shared/rangeInterruptionLifecycle';
import { deepFreeze, jsonCopy } from '@/main/domain/freeze';
import { nonNegativeInteger, positiveInteger, requiredText } from '@/main/domain/guards';
import type { CompetitionTypeDefinition } from '@/shared/competitionTypes';
import type { CreateRangeInterruptionCasePayload } from '@/shared/ipc/contracts';
import {
  recommendQualificationTimedTargetInterruption,
  type QualificationTimedTargetRecoveryCapability,
} from '@sasakiuri/saika-rules';

export interface QualificationTimedTargetRulePackSnapshot {
  readonly id: string;
  readonly schemaVersion: number;
  readonly fingerprintSha256: string;
}

export interface QualificationTimedTargetInterruptionContext {
  readonly competitionTypeId: string;
  readonly rulePack: QualificationTimedTargetRulePackSnapshot | null;
  readonly stageId: string;
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly timedTargetProgramId: string;
  readonly seriesShotLimit: number;
  readonly recordedShots: number;
  readonly seriesComplete: boolean;
  readonly laneSnapshotCapturedAt: string;
  /** Immutable copy used so later registry changes cannot rewrite the original recommendation. */
  readonly recoveryCapability: QualificationTimedTargetRecoveryCapability;
}

type RequestedQualificationTimedTargetContext = NonNullable<
  CreateRangeInterruptionCasePayload['qualificationTimedTargetContext']
>;

/** Throws unless the interruption qualifies for ISSF 8.8.1 Qualification series recovery. */
export function assertQualificationSeriesRecoveryApplies(
  interruption: Pick<CreateRangeInterruptionCasePayload, 'cause' | 'phase' | 'laneId'>,
): void {
  const refusal = qualificationRecoveryRefusal(interruption.cause, interruption.phase);
  if (refusal) throw new Error(refusal);
  if (!interruption.laneId) throw new Error('Qualification series recovery requires an affected Lane');
}

/** Captures the requested series and the competition type's recovery policy for a Qualification interruption. */
export function qualificationTimedTargetContextFor(
  definition: CompetitionTypeDefinition,
  requested: RequestedQualificationTimedTargetContext,
): QualificationTimedTargetInterruptionContext {
  const recovery = definition.timedTarget?.recovery;
  if (recovery?.procedure !== 'QUALIFICATION') {
    throw new Error(`Competition type ${definition.id} has no Qualification timed-target recovery policy`);
  }
  const stage = definition.config.stages[requested.stageIndex];
  if (!stage || stage.type !== 'match' || !stage.id) {
    throw new Error(`Competition type ${definition.id} has no MATCH stage ${requested.stageIndex}`);
  }
  const series = stage.series[requested.seriesIndex];
  if (!series?.timedTargetProgramId || series.shots <= 0) {
    throw new Error(
      `Competition type ${definition.id} has no timed series at ${requested.stageIndex}:${requested.seriesIndex}`,
    );
  }
  const identity = definition.rulePackIdentity;
  return createQualificationTimedTargetInterruptionContext({
    competitionTypeId: definition.id,
    rulePack: identity
      ? {
          id: identity.id,
          schemaVersion: identity.schemaVersion,
          fingerprintSha256: identity.fingerprint.value,
        }
      : null,
    stageId: stage.id,
    stageIndex: requested.stageIndex,
    seriesIndex: requested.seriesIndex,
    timedTargetProgramId: series.timedTargetProgramId,
    seriesShotLimit: series.shots,
    recordedShots: requested.recordedShots,
    seriesComplete: requested.seriesComplete,
    laneSnapshotCapturedAt: requested.laneSnapshotCapturedAt,
    recoveryCapability: recovery,
  });
}

export function createQualificationTimedTargetInterruptionContext(
  input: QualificationTimedTargetInterruptionContext,
): QualificationTimedTargetInterruptionContext {
  const value = jsonCopy(input);
  requiredText(value.competitionTypeId, 'competitionTypeId');
  requiredText(value.stageId, 'stageId');
  nonNegativeInteger(value.stageIndex, 'stageIndex');
  nonNegativeInteger(value.seriesIndex, 'seriesIndex');
  requiredText(value.timedTargetProgramId, 'timedTargetProgramId');
  positiveInteger(value.seriesShotLimit, 'seriesShotLimit');
  nonNegativeInteger(value.recordedShots, 'recordedShots');
  if (value.recordedShots > value.seriesShotLimit) throw new Error('recordedShots must not exceed seriesShotLimit');
  if (value.seriesComplete && value.recordedShots !== value.seriesShotLimit) {
    throw new Error('A completed series must contain its full recorded shot count');
  }
  if (!Number.isFinite(Date.parse(value.laneSnapshotCapturedAt))) {
    throw new Error('laneSnapshotCapturedAt must be a valid ISO date');
  }
  if (value.rulePack) {
    requiredText(value.rulePack.id, 'rulePack.id');
    positiveInteger(value.rulePack.schemaVersion, 'rulePack.schemaVersion');
    if (!/^[a-f0-9]{64}$/.test(value.rulePack.fingerprintSha256)) {
      throw new Error('rulePack.fingerprintSha256 must be a lowercase SHA-256 value');
    }
  }
  if (value.recoveryCapability.procedure !== 'QUALIFICATION') {
    throw new Error('A Qualification timed-target context requires a Qualification recovery capability');
  }
  // Exercises both the stage lookup and the captured series facts at the boundary.
  recommendQualificationTimedTargetInterruption(value.recoveryCapability, {
    stageId: value.stageId,
    interruptionSeconds: 0,
    seriesShotLimit: value.seriesShotLimit,
    recordedShots: value.recordedShots,
    seriesComplete: value.seriesComplete,
  });
  return deepFreeze(value);
}

export function positionAtInterruption(
  context: QualificationTimedTargetInterruptionContext,
): QualificationRecoveryPosition {
  return {
    stageIndex: context.stageIndex,
    seriesIndex: context.seriesIndex,
    expectedMatchProgramId: context.timedTargetProgramId,
    expectedSeriesShotLimit: context.seriesShotLimit,
    expectedRecordedShots: context.recordedShots,
  };
}
