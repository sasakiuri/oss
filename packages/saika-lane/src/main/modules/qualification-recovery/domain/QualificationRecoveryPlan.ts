// SPDX-License-Identifier: Apache-2.0
import type { TimedTargetProgram } from '@sasakiuri/saika-rules';

import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';

import { buildQualificationRecoveryProgram } from './QualificationRecoveryProgram';
import type { QualificationRecoveryRunRecord, StartQualificationRecoveryRunInput } from './QualificationRecoveryRun';

/** Match the completed sighting to this decision before measuring the mandatory pause. */
export function assertCompletedSighting(
  input: StartQualificationRecoveryRunInput,
  sighting: QualificationRecoveryRunRecord | null,
  minimumPauseSeconds: number,
): void {
  if (!Number.isInteger(minimumPauseSeconds) || minimumPauseSeconds < 0) {
    throw new Error('The sighting pause must be a non-negative integer');
  }
  if (
    !sighting ||
    sighting.status !== 'COMPLETED' ||
    sighting.authorization.phase !== 'EXTRA_SIGHTING' ||
    sighting.decisionId !== input.decisionId ||
    sighting.interruptionId !== input.interruptionId ||
    sighting.competitionId !== input.competitionId ||
    sighting.stageIndex !== input.stageIndex ||
    sighting.seriesIndex !== input.seriesIndex ||
    !sighting.terminalAt
  ) {
    throw new Error('The authorized sighting prerequisite has no matching completed Lane evidence');
  }
  if (input.loadAt.getTime() < sighting.terminalAt.getTime() + minimumPauseSeconds * 1000) {
    throw new Error('Recovery LOAD must wait until the pause after sighting ends');
  }
}

/** Validate the current series and prepare timing without starting a run or changing the competition. */
export function planQualificationRecovery(
  input: StartQualificationRecoveryRunInput,
  competition: CompetitionState | null,
): { executionProgram: TimedTargetProgram; targetProfileId: string } {
  if (!competition) throw new Error(`Competition not found: ${input.competitionId}`);
  const stage = requireRecoveryStage(input, competition);
  const timedTarget = competition.config.timedTarget;
  if (timedTarget?.recovery.procedure !== 'QUALIFICATION') {
    throw new Error('The Lane Rule Pack has no Qualification timed-target recovery capability');
  }
  const matchProgram = competition.timedTargetProgram(input.expectedMatchProgramId);
  if (!matchProgram) throw new Error(`MATCH timed-target program not found: ${input.expectedMatchProgramId}`);
  const sightingProgram = stage.sightingTimedTargetProgramId
    ? competition.timedTargetProgram(stage.sightingTimedTargetProgramId)
    : undefined;
  assertRemainingShots(input);
  const executionProgram = buildQualificationRecoveryProgram({
    authorization: input.authorization,
    matchProgram,
    ...(sightingProgram ? { sightingProgram } : {}),
  });
  const targetProfileId = competition.effectiveTargetProfileId;
  if (!targetProfileId) throw new Error('Qualification recovery stage has no target scoring profile');
  if (input.decidedAt.getTime() > input.loadAt.getTime()) {
    throw new Error('Qualification recovery LOAD cannot precede the official decision');
  }
  return { executionProgram, targetProfileId };
}

function requireRecoveryStage(input: StartQualificationRecoveryRunInput, competition: CompetitionState) {
  if (competition.phase !== 'ACTIVE' && competition.phase !== 'SERIES_COMPLETE') {
    throw new Error(`Qualification recovery cannot run from competition phase ${competition.phase}`);
  }
  if (!competition.isQualification()) {
    throw new Error('Qualification recovery requires a Qualification competition');
  }
  if (competition.currentStageIndex !== input.stageIndex || competition.currentSeriesIndex !== input.seriesIndex) {
    throw new Error(
      `Recovery context ${input.stageIndex}:${input.seriesIndex} does not match Lane ${competition.currentStageIndex}:${competition.currentSeriesIndex}`,
    );
  }

  const stage = competition.currentStageConfig;
  const series = competition.currentSeriesConfig;
  if (!stage.scored) throw new Error('Qualification recovery requires a scored stage');
  if (series.timedTargetProgramId !== input.expectedMatchProgramId) {
    throw new Error(
      `Recovery program ${input.expectedMatchProgramId} does not match Lane ${series.timedTargetProgramId ?? 'none'}`,
    );
  }
  if (series.maxShots !== input.expectedSeriesShotLimit) {
    throw new Error(`Recovery shot limit ${input.expectedSeriesShotLimit} does not match Lane ${series.maxShots}`);
  }
  if (competition.seriesShotCount !== input.expectedRecordedShots) {
    throw new Error(
      `Recovery recorded-shot count ${input.expectedRecordedShots} does not match Lane ${competition.seriesShotCount}`,
    );
  }
  return stage;
}

function assertRemainingShots(input: StartQualificationRecoveryRunInput): void {
  if (input.authorization.phase !== 'SERIES_RECOVERY') return;
  const recovery = input.authorization.seriesRecovery;
  if (recovery.treatment !== 'COMPLETE_REMAINING_SHOTS') return;
  const remaining = input.expectedSeriesShotLimit - input.expectedRecordedShots;
  if (recovery.shotsToFire !== remaining) {
    throw new Error(`Series completion must fire the ${remaining} remaining shot(s)`);
  }
}
