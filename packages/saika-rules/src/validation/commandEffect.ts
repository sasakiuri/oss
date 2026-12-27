// SPDX-License-Identifier: Apache-2.0
import type {
  CourseOfFireCapability,
  RuleCommandEffect,
  RuleCommandScriptStep,
  RulePackCapabilities,
  RuleSeries,
  RuleStage,
  TimedTargetCapability,
} from '../RulePackDefinition';

import { validatePositiveInteger, validateText } from './primitives';

type FiringEffect = Extract<RuleCommandEffect, { type: 'OPEN_FIRING' }>;
type TimedEffect = Extract<RuleCommandEffect, { type: 'RUN_TIMED_TARGET' }>;

interface CourseSelection {
  readonly stage: RuleStage;
  readonly series: readonly RuleSeries[];
}

export function validateCommandEffect(capabilities: RulePackCapabilities, { id, effect }: RuleCommandScriptStep): void {
  if (effect.type === 'NONE' || effect.type === 'DECLARE_RESULTS') return;
  const name = `Command step ${id}`;
  if (effect.type === 'CHECKPOINT') {
    if (effect.afterMatchShot === undefined) return;
    validatePositiveInteger(effect.afterMatchShot, `${name} afterMatchShot`);
    if (effect.afterMatchShot > capabilities.ranking.totalShots) {
      throw new Error(`${name} checkpoint exceeds the course of fire`);
    }
    return;
  }

  // A bad series reference takes precedence over window, program and participant errors.
  const selection = selectCourseSeries(name, effect, capabilities.courseOfFire);
  if (effect.type === 'LOAD' || effect.type === 'CLOSE_FIRING') return;
  if (selection) validateFiringSeries(name, effect, selection);
  if (effect.type === 'OPEN_FIRING') {
    validateOpenFiring(name, effect);
  } else {
    validateTimedTarget(name, effect, capabilities.timedTarget);
    if (selection) validateCourseProgram(name, effect, selection);
  }
}

function selectCourseSeries(
  name: string,
  effect: Extract<RuleCommandEffect, { purpose: string }>,
  course: CourseOfFireCapability,
): CourseSelection | undefined {
  const { target } = effect;
  // A timed sighting program belongs to a MATCH stage. Untimed sighting and shoot-offs stand alone.
  const targetsCourse =
    effect.purpose === 'MATCH' || (effect.type === 'RUN_TIMED_TARGET' && effect.purpose === 'SIGHTING');
  if (!targetsCourse) {
    if (target) throw new Error(`${name} ${effect.purpose} effect must not target a MATCH series`);
    return;
  }
  if (!target) throw new Error(`${name} MATCH effect requires a series target`);
  const stage = course.stages[target.stageIndex];
  if (!stage || stage.id !== target.stageId || stage.phase !== 'MATCH' || !stage.series[target.seriesIndex]) {
    throw new Error(`${name} targets an unavailable MATCH series`);
  }
  const count = target.seriesCount ?? 1;
  validatePositiveInteger(count, `${name} target seriesCount`);
  const series = stage.series.slice(target.seriesIndex, target.seriesIndex + count);
  if (series.length !== count) throw new Error(`${name} targets an unavailable MATCH series range`);
  return { stage, series };
}

function validateFiringSeries(name: string, effect: FiringEffect | TimedEffect, selection: CourseSelection): void {
  const expectedShots = selection.series.reduce((sum, series) => sum + series.shots, 0);
  if (effect.shotsPerParticipant !== expectedShots) {
    throw new Error(`${name} shots must match its course-of-fire series`);
  }
  if (effect.type === 'OPEN_FIRING' && effect.durationSeconds !== selection.stage.timer.durationSeconds) {
    throw new Error(`${name} duration must match its course-of-fire timer`);
  }
}

function validateOpenFiring(name: string, effect: FiringEffect): void {
  validatePositiveInteger(effect.durationSeconds, `${name} effect durationSeconds`);
  if (effect.purpose === 'SHOOT_OFF' && effect.shotsPerParticipant === undefined) {
    throw new Error(`${name} SHOOT_OFF effect requires shotsPerParticipant`);
  }
  if (effect.shotsPerParticipant !== undefined) {
    validatePositiveInteger(effect.shotsPerParticipant, `${name} effect shotsPerParticipant`);
  }
}

function validateTimedTarget(name: string, effect: TimedEffect, timing: TimedTargetCapability | undefined): void {
  validateText(effect.programId, `${name} programId`);
  validatePositiveInteger(effect.shotsPerParticipant, `${name} effect shotsPerParticipant`);
  validateParticipantCount(name, effect);

  const program = timing?.programs.find((candidate) => candidate.id === effect.programId);
  if (!program || program.purpose !== effect.purpose) {
    throw new Error(`${name} references an unavailable ${effect.purpose} timed target program`);
  }
  const programShots = program.exposures.reduce((sum, exposure) => sum + exposure.maximumShots, 0);
  if (programShots !== effect.shotsPerParticipant) {
    throw new Error(`${name} shot count must match timed target program ${program.id}`);
  }

  if (effect.purpose === 'SHOOT_OFF') {
    validateShootOff(name, effect);
  } else if (effect.participantExecution !== undefined || effect.participantOrder !== undefined) {
    throw new Error(`${name} participant execution metadata is only valid for a SHOOT_OFF`);
  }
}

function validateParticipantCount(name: string, effect: TimedEffect): void {
  if (effect.participantSelection === 'OFFICIAL_SELECTED') {
    if (effect.requiredParticipantCount === undefined) {
      throw new Error(`${name} OFFICIAL_SELECTED effect requires requiredParticipantCount`);
    }
    validatePositiveInteger(effect.requiredParticipantCount, `${name} effect requiredParticipantCount`);
  } else if (effect.requiredParticipantCount !== undefined) {
    throw new Error(`${name} requiredParticipantCount requires OFFICIAL_SELECTED`);
  }
}

function validateShootOff(name: string, effect: Extract<TimedEffect, { purpose: 'SHOOT_OFF' }>): void {
  if (effect.participantSelection !== 'TIED_ONLY') {
    throw new Error(`${name} timed SHOOT_OFF must select tied participants only`);
  }
  if (effect.participantExecution === 'SEQUENTIAL') {
    if (effect.participantOrder !== 'FINAL_START_NUMBER_ASCENDING') {
      throw new Error(`${name} sequential SHOOT_OFF requires a participant order`);
    }
  } else if (effect.participantExecution !== 'SIMULTANEOUS') {
    throw new Error(`${name} timed SHOOT_OFF requires a participant execution mode`);
  } else if (effect.participantOrder !== undefined) {
    throw new Error(`${name} simultaneous SHOOT_OFF must not define a participant order`);
  }
}

function validateCourseProgram(name: string, effect: TimedEffect, { stage, series }: CourseSelection): void {
  if (effect.purpose === 'SIGHTING' && stage.sightingTimedTargetProgramId !== effect.programId) {
    throw new Error(`${name} SIGHTING program does not match its target stage`);
  }
  if (effect.purpose === 'MATCH' && series.some((item) => item.timedTargetProgramId !== effect.programId)) {
    throw new Error(`${name} MATCH program does not match its target series`);
  }
}
