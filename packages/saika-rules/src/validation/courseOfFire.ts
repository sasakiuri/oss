// SPDX-License-Identifier: Apache-2.0
import { courseTotals } from '../courseTotals';
import type { CourseOfFireCapability, RulePack, RuleSeries, RuleStage } from '../RulePackDefinition';

import { validateNonNegativeInteger, validatePositiveInteger, validateText } from './primitives';

export function validateCourseOfFire(pack: RulePack): void {
  const { courseOfFire, ranking } = pack.capabilities;
  if (courseOfFire.stages.length === 0) throw new Error('courseOfFire.stages must not be empty');
  if (typeof courseOfFire.hasRelays !== 'boolean') throw new Error('courseOfFire.hasRelays must be a boolean');
  validateParticipantLimits(courseOfFire);
  const stageIds = new Set<string>();
  for (const stage of courseOfFire.stages) {
    validateText(stage.id, 'stage.id');
    if (stageIds.has(stage.id)) throw new Error('courseOfFire.stages must have unique IDs');
    stageIds.add(stage.id);
    validateStage(stage);
  }

  const { totalShots, totalSeries } = courseTotals(courseOfFire.stages);
  // Lane needs a scored series, and the published competition carries an exact positive shot count.
  validatePositiveInteger(totalShots, 'courseOfFire total match shots');
  if (ranking.totalShots !== totalShots) {
    throw new Error(`ranking.totalShots must equal the course of fire total (${totalShots})`);
  }
  if (ranking.totalSeries !== totalSeries) {
    throw new Error(`ranking.totalSeries must equal the course of fire total (${totalSeries})`);
  }
}

function validateParticipantLimits({ minimumParticipants, maximumParticipants }: CourseOfFireCapability): void {
  if (minimumParticipants !== undefined) {
    validateNonNegativeInteger(minimumParticipants, 'courseOfFire.minimumParticipants');
  }
  if (maximumParticipants !== undefined) {
    validatePositiveInteger(maximumParticipants, 'courseOfFire.maximumParticipants');
    if (minimumParticipants !== undefined && minimumParticipants > maximumParticipants) {
      throw new Error('courseOfFire.minimumParticipants must not exceed maximumParticipants');
    }
  }
}

function validateStage(stage: RuleStage): void {
  validateText(stage.name, 'stage.name');
  if (!['PREPARATION', 'MATCH'].includes(stage.phase)) throw new Error(`Stage ${stage.id} has an unsupported phase`);
  if (typeof stage.requiresNewSession !== 'boolean') {
    throw new Error(`Stage ${stage.id} requiresNewSession must be a boolean`);
  }
  if (stage.seriesTransition !== undefined && !['AUTOMATIC', 'OFFICIAL_COMMAND'].includes(stage.seriesTransition)) {
    throw new Error(`Stage ${stage.id} has an unsupported seriesTransition`);
  }
  if (stage.series.length === 0) throw new Error(`Stage ${stage.id} must contain a series`);
  if (!['series', 'stage', 'shot'].includes(stage.timer?.mode)) {
    throw new Error(`Stage ${stage.id} has an unsupported timer.mode`);
  }
  validatePositiveInteger(stage.timer.durationSeconds, `Stage ${stage.id} timer duration`);
  for (const series of stage.series) validateSeries(stage, series);

  if (stage.targetProfileId !== undefined) validateText(stage.targetProfileId, `Stage ${stage.id} targetProfileId`);
  if (stage.scoringGaugeProfileId !== undefined) {
    validateText(stage.scoringGaugeProfileId, `Stage ${stage.id} scoringGaugeProfileId`);
  }
  if (stage.sightingTimedTargetProgramId !== undefined) {
    validateText(stage.sightingTimedTargetProgramId, `Stage ${stage.id} sightingTimedTargetProgramId`);
  }
  if (stage.elimination !== undefined) {
    if (stage.elimination?.checkpointUnit !== 'series') {
      throw new Error(`Stage ${stage.id} elimination checkpointUnit must be series`);
    }
    if (stage.elimination.tieResolution !== 'shoot-off') {
      throw new Error(`Stage ${stage.id} elimination tieResolution must be shoot-off`);
    }
    validatePositiveInteger(stage.elimination.athletesPerCheckpoint, `Stage ${stage.id} athletesPerCheckpoint`);
    if (stage.elimination.checkpointEverySeries !== undefined) {
      validatePositiveInteger(stage.elimination.checkpointEverySeries, `Stage ${stage.id} checkpointEverySeries`);
    }
  }
}

function validateSeries(stage: RuleStage, series: RuleSeries): void {
  validateNonNegativeInteger(series.shots, `Stage ${stage.id} series shots`);
  if (series.label !== undefined) validateText(series.label, `Stage ${stage.id} series label`);
  if (series.position !== undefined && !['KNEELING', 'PRONE', 'STANDING'].includes(series.position)) {
    throw new Error(`Stage ${stage.id} has an unsupported series position`);
  }
  if (series.purpose !== undefined && !['MATCH', 'POSITION_CHANGE_AND_SIGHTING'].includes(series.purpose)) {
    throw new Error(`Stage ${stage.id} has an unsupported series purpose`);
  }
  if (series.targetModeControl !== undefined && !['ATHLETE', 'RANGE_OFFICIAL'].includes(series.targetModeControl)) {
    throw new Error(`Stage ${stage.id} has an unsupported series targetModeControl`);
  }
  if (stage.phase === 'MATCH' && series.shots === 0 && series.purpose !== 'POSITION_CHANGE_AND_SIGHTING') {
    throw new Error(`Match stage ${stage.id} can use zero shots only for position change and sighting`);
  }
  if (series.purpose === 'POSITION_CHANGE_AND_SIGHTING') {
    if (stage.phase !== 'MATCH' || series.shots !== 0 || !series.position) {
      throw new Error(`Stage ${stage.id} position-change series requires a MATCH stage, zero shots, and position`);
    }
  }
  if (series.timedTargetProgramId !== undefined) {
    validateText(series.timedTargetProgramId, `Stage ${stage.id} timedTargetProgramId`);
  }
}
