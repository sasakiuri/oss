// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  defineRulePack,
  ISSF_2026_AP60_FINAL,
  ISSF_2026_P25_FINAL,
  ISSF_2026_RFPM_FINAL,
  type RuleCommandEffect,
  type RuleCommandFiringPurpose,
  type RulePack,
} from '../src';

function command(source: RulePack, type: RuleCommandEffect['type'], purpose?: RuleCommandFiringPurpose) {
  const pack = structuredClone(source);
  const script = pack.capabilities.commands!.finalScript!;
  const step = [...script.main, ...script.shootOff].find(
    ({ effect }) =>
      effect.type === type && (purpose === undefined || ('purpose' in effect && effect.purpose === purpose)),
  );
  if (!step) throw new Error(`Missing ${type} in ${source.id}`);

  const { id, effect } = step;
  // Simulate an incoming definition that has not passed registration yet.
  function register(fields: Record<string, unknown>) {
    Object.assign(effect, fields);
    return defineRulePack(pack);
  }
  return { pack, id, register };
}

describe('Final command series references', () => {
  const target = { stageId: 'FIRST_STAGE', stageIndex: 1, seriesIndex: 0 };

  it.each([
    [{ target: undefined }, 'MATCH effect requires a series target'],
    [{ target: { ...target, stageId: 'UNKNOWN' } }, 'targets an unavailable MATCH series'],
    [{ target: { ...target, seriesCount: 0 } }, 'target seriesCount must be a positive integer'],
    [{ target: { ...target, seriesCount: 100 } }, 'targets an unavailable MATCH series range'],
    [{ target: { ...target, seriesCount: 2 } }, 'shots must match its course-of-fire series'],
    [{ durationSeconds: 0 }, 'duration must match its course-of-fire timer'],
  ] as const)('checks the entire MATCH series range before validating firing fields (%#)', (fields, reason) => {
    const { pack, id, register } = command(ISSF_2026_AP60_FINAL, 'OPEN_FIRING', 'MATCH');
    expect(() => register(fields)).toThrow(new Error(`Command step ${id} ${reason}`));
    expect(Object.isFrozen(pack)).toBe(false);
  });

  it.each([
    ['LOAD', 'MATCH', { target: undefined }, 'MATCH effect requires a series target'],
    ['CLOSE_FIRING', 'SHOOT_OFF', { target }, 'SHOOT_OFF effect must not target a MATCH series'],
    ['CHECKPOINT', undefined, { afterMatchShot: 25 }, 'checkpoint exceeds the course of fire'],
    ['OPEN_FIRING', 'SHOOT_OFF', { shotsPerParticipant: undefined }, 'SHOOT_OFF effect requires shotsPerParticipant'],
  ] as const)('checks %s against its applicable course limits', (type, purpose, fields, reason) => {
    const { id, register } = command(ISSF_2026_AP60_FINAL, type, purpose);
    expect(() => register(fields)).toThrow(new Error(`Command step ${id} ${reason}`));
  });
});

describe('Final timed target commands', () => {
  it.each([
    [{ programId: ' ' }, 'programId is required'],
    [
      { programId: 'missing', requiredParticipantCount: undefined },
      'OFFICIAL_SELECTED effect requires requiredParticipantCount',
    ],
    [{ requiredParticipantCount: 0 }, 'effect requiredParticipantCount must be a positive integer'],
    [{ participantSelection: 'ALL_ACTIVE' }, 'requiredParticipantCount requires OFFICIAL_SELECTED'],
    [
      { programId: 'missing', participantExecution: 'SIMULTANEOUS' },
      'references an unavailable MATCH timed target program',
    ],
    [
      { participantOrder: 'FINAL_START_NUMBER_ASCENDING' },
      'participant execution metadata is only valid for a SHOOT_OFF',
    ],
  ] as const)('checks selection, program, then execution metadata (%#)', (fields, reason) => {
    const { pack, id, register } = command(ISSF_2026_RFPM_FINAL, 'RUN_TIMED_TARGET', 'MATCH');
    expect(() => register(fields)).toThrow(new Error(`Command step ${id} ${reason}`));
    expect(Object.isFrozen(pack)).toBe(false);
  });

  it.each([
    ['SIGHTING', 'SIGHTING program does not match its target stage'],
    ['MATCH', 'MATCH program does not match its target series'],
  ] as const)('checks the %s program against its course reference', (purpose, reason) => {
    const { pack, id, register } = command(ISSF_2026_P25_FINAL, 'RUN_TIMED_TARGET', purpose);
    const program = pack.capabilities.timedTarget!.programs.find((candidate) => candidate.purpose === purpose)!;
    Object.assign(program, { id: 'different-program' });
    expect(() => register({ programId: program.id })).toThrow(new Error(`Command step ${id} ${reason}`));
  });

  it.each([
    [{ shotsPerParticipant: 1 }, 'shot count must match timed target program P25_FINAL_SHOOT_OFF_RAPID_3_7'],
    [{ participantSelection: 'ALL_ACTIVE' }, 'timed SHOOT_OFF must select tied participants only'],
    [{ participantExecution: undefined }, 'timed SHOOT_OFF requires a participant execution mode'],
    [{ participantExecution: 'SEQUENTIAL' }, 'sequential SHOOT_OFF requires a participant order'],
    [
      { participantOrder: 'FINAL_START_NUMBER_ASCENDING' },
      'simultaneous SHOOT_OFF must not define a participant order',
    ],
  ] as const)('checks the shoot-off program before participant execution and order (%#)', (fields, reason) => {
    const { pack, id, register } = command(ISSF_2026_P25_FINAL, 'RUN_TIMED_TARGET', 'SHOOT_OFF');
    expect(() => register(fields)).toThrow(new Error(`Command step ${id} ${reason}`));
    expect(Object.isFrozen(pack)).toBe(false);
  });
});
