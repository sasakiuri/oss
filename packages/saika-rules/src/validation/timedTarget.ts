// SPDX-License-Identifier: Apache-2.0
import type { FinalCommandScriptCapability, RulePack, RuleStage, TimedTargetProgram } from '../RulePackDefinition';

import { validateNonNegativeInteger, validatePositiveInteger, validateText } from './primitives';
import { validateTimedTargetRecovery } from './timedTargetRecovery';

export function validateTimedTargetCapability(pack: RulePack): void {
  const { timedTarget, courseOfFire, commands } = pack.capabilities;
  const { stages } = courseOfFire;
  if (!timedTarget) {
    if (stages.some(referencesTimedTarget)) throw new Error('courseOfFire references a missing timedTarget capability');
    return;
  }
  const programs = indexPrograms(timedTarget.programs);
  validateProgramReferences(stages, commands?.finalScript, programs);
  validateTimedTargetRecovery(pack.round, stages, timedTarget.recovery);
}

function referencesTimedTarget(stage: RuleStage): boolean {
  return (
    stage.sightingTimedTargetProgramId !== undefined ||
    stage.series.some((series) => series.timedTargetProgramId !== undefined)
  );
}

function indexPrograms(programs: readonly TimedTargetProgram[]): ReadonlyMap<string, TimedTargetProgram> {
  if (programs.length === 0) throw new Error('timedTarget.programs must not be empty');
  const byId = new Map<string, TimedTargetProgram>();
  for (const program of programs) {
    validateText(program.id, 'timedTarget.programs.id');
    const name = `Timed target program ${program.id}`;
    validateText(program.label, `${name} label`);
    validateText(program.ruleReference, `${name} ruleReference`);
    if (byId.has(program.id)) throw new Error('timedTarget.programs must have unique IDs');
    validateTiming(program, name);
    byId.set(program.id, program);
  }
  return byId;
}

function validateTiming(program: TimedTargetProgram, name: string): void {
  validatePositiveInteger(program.loadPreparationSeconds, `${name} loadPreparationSeconds`);
  validatePositiveInteger(program.attentionDelayMilliseconds, `${name} attentionDelayMilliseconds`);
  validateNonNegativeInteger(program.attentionToleranceMilliseconds, `${name} attentionToleranceMilliseconds`);
  validateNonNegativeInteger(program.betweenExposuresMilliseconds, `${name} betweenExposuresMilliseconds`);
  validatePositiveInteger(program.minimumPauseAfterSeconds, `${name} minimumPauseAfterSeconds`);
  if (program.exposures.length === 0) throw new Error(`${name} requires an exposure`);
  if (program.unloadPause) {
    validatePositiveInteger(program.unloadPause.minimumSeconds, `${name} unload pause`);
    validateText(program.unloadPause.ruleReference, `${name} unload pause reference`);
  }
  for (const exposure of program.exposures) {
    validatePositiveInteger(exposure.nominalDurationMilliseconds, `${name} nominalDurationMilliseconds`);
    validateNonNegativeInteger(exposure.signalExtensionMilliseconds, `${name} signalExtensionMilliseconds`);
    validateNonNegativeInteger(exposure.recordingAfterTimeMilliseconds, `${name} recordingAfterTimeMilliseconds`);
    validatePositiveInteger(exposure.maximumShots, `${name} maximumShots`);
  }
}

function validateProgramReferences(
  stages: readonly RuleStage[],
  script: FinalCommandScriptCapability | undefined,
  programsById: ReadonlyMap<string, TimedTargetProgram>,
): void {
  const referencedIds = new Set<string>();
  for (const stage of stages) {
    if (stage.sightingTimedTargetProgramId) {
      const program = programsById.get(stage.sightingTimedTargetProgramId);
      if (!program || program.purpose !== 'SIGHTING') {
        throw new Error(`Stage ${stage.id} references an unavailable SIGHTING timed target program`);
      }
      referencedIds.add(program.id);
    }
    for (const series of stage.series) {
      if (!series.timedTargetProgramId) continue;
      const program = programsById.get(series.timedTargetProgramId);
      if (!program || program.purpose !== 'MATCH' || stage.phase !== 'MATCH') {
        throw new Error(`Stage ${stage.id} references an unavailable MATCH timed target program`);
      }
      const programShots = program.exposures.reduce((sum, exposure) => sum + exposure.maximumShots, 0);
      if (programShots !== series.shots) {
        throw new Error(`Timed target program ${program.id} shot limit must match its course-of-fire series`);
      }
      referencedIds.add(program.id);
    }
  }
  for (const step of [...(script?.main ?? []), ...(script?.shootOff ?? [])]) {
    if (step.effect.type === 'RUN_TIMED_TARGET') referencedIds.add(step.effect.programId);
  }
  for (const id of programsById.keys()) {
    if (!referencedIds.has(id)) {
      throw new Error(`Timed target program ${id} is not referenced by the course of fire or Final command script`);
    }
  }
}
