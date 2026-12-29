import type { FinalCommandScriptCapability, RuleCommandScriptStep, RulePack } from '../RulePackDefinition';

import { validateCommandEffect } from './commandEffect';
import { assertSupportedFinalCommandScript } from './finalCommandScript';
import { validateNonNegativeInteger, validatePositiveInteger, validateText } from './primitives';

export function validateCommands(pack: RulePack): void {
  const commands = pack.capabilities.commands;
  if (commands) {
    validatePositiveInteger(commands.preparationAndSightingSeconds, 'commands.preparationAndSightingSeconds');
    if (commands.athleteCallToLineLeadSeconds !== undefined) {
      validatePositiveInteger(commands.athleteCallToLineLeadSeconds, 'commands.athleteCallToLineLeadSeconds');
    }
    if (commands.sightingTargetVisibilityLeadSeconds !== undefined) {
      validatePositiveInteger(
        commands.sightingTargetVisibilityLeadSeconds,
        'commands.sightingTargetVisibilityLeadSeconds',
      );
    }
    if (commands.setupPeriodSeconds !== undefined) {
      validatePositiveInteger(commands.setupPeriodSeconds, 'commands.setupPeriodSeconds');
    }
    if (commands.resetPauseSeconds !== undefined) {
      validatePositiveInteger(commands.resetPauseSeconds, 'commands.resetPauseSeconds');
    }
    validateWarnings(
      commands.preparationWarningsAtRemainingSeconds,
      commands.preparationAndSightingSeconds,
      'commands.preparationWarningsAtRemainingSeconds',
    );
    validateWarnings(commands.matchWarningsAtRemainingSeconds, undefined, 'commands.matchWarningsAtRemainingSeconds');
    if (commands.finalScript !== undefined) validateFinalCommandScript(pack, commands.finalScript);
  }
}

function validateFinalCommandScript(pack: RulePack, script: FinalCommandScriptCapability): void {
  assertSupportedFinalCommandScript(script);
  if (pack.round !== 'FINAL') throw new Error('commands.finalScript is only valid for Finals');
  validateText(script.version, 'commands.finalScript.version');
  if (script.source) {
    validateText(script.source.organization, 'commands.finalScript.source.organization');
    validateText(script.source.title, 'commands.finalScript.source.title');
    validateText(script.source.version, 'commands.finalScript.source.version');
  }
  if (script.main.length === 0) throw new Error('commands.finalScript.main must not be empty');
  if (script.shootOff.length === 0) throw new Error('commands.finalScript.shootOff must not be empty');

  const ids = new Set<string>();
  for (const [branch, steps] of [
    ['main', script.main],
    ['shootOff', script.shootOff],
  ] as const) {
    for (const step of steps) {
      validateText(step.id, `commands.finalScript.${branch}.id`);
      validateText(step.text, `commands.finalScript step ${step.id} text`);
      validateText(step.ruleReference, `commands.finalScript step ${step.id} ruleReference`);
      if (ids.has(step.id)) throw new Error('commands.finalScript steps must have unique IDs');
      ids.add(step.id);
      validateCommandStepTiming(step);
      validateCommandEffect(pack.capabilities, step);
    }
  }

  const checkpoints = pack.capabilities.ranking.finalCheckpoints;
  if (checkpoints) {
    // Each placing needs its own step, including simultaneous placings.
    // The repeatable tie-break branch does not advance the placing order.
    const shots = script.main.flatMap(({ effect }) => (effect.type === 'CHECKPOINT' ? [effect.afterMatchShot] : []));
    if (
      shots.length !== checkpoints.length ||
      shots.some((shot, index) => shot !== undefined && shot !== checkpoints[index]!.afterMatchShot)
    ) {
      throw new Error('commands.finalScript.main checkpoints must match ranking.finalCheckpoints in order');
    }
  }
}

function validateCommandStepTiming(step: RuleCommandScriptStep): void {
  const timing = step.timing;
  if (timing.mode === 'SCHEDULED_START_OFFSET') {
    if (!Number.isInteger(timing.offsetSeconds)) {
      throw new Error(`Command step ${step.id} scheduled offset must be an integer`);
    }
    return;
  }
  if (timing.mode === 'AFTER_PREVIOUS') {
    validateNonNegativeInteger(timing.delaySeconds, `Command step ${step.id} delay`);
    return;
  }
  if (timing.mode === 'TIME_OR_ALL_SHOTS') {
    validatePositiveInteger(timing.durationSeconds, `Command step ${step.id} durationSeconds`);
    validatePositiveInteger(timing.shotsPerParticipant, `Command step ${step.id} shotsPerParticipant`);
  }
}

function validateWarnings(values: readonly number[], upperBound: number | undefined, name: string): void {
  const unique = new Set<number>();
  for (const value of values) {
    validatePositiveInteger(value, name);
    if (upperBound !== undefined && value >= upperBound) {
      throw new Error(`${name} must occur before the timer starts`);
    }
    if (unique.has(value)) throw new Error(`${name} must not contain duplicates`);
    unique.add(value);
  }
}
