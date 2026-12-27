// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { defineRulePack, ISSF_2026_P25, ISSF_2026_P25_FINAL, type RulePack, type TimedTargetCapability } from '../src';

function withTiming(pack: RulePack, timing: Partial<TimedTargetCapability>): RulePack {
  return {
    ...pack,
    capabilities: { ...pack.capabilities, timedTarget: { ...pack.capabilities.timedTarget!, ...timing } },
  };
}

describe('timed target program validation', () => {
  const programs = ISSF_2026_P25.capabilities.timedTarget!.programs;
  const first = programs[0]!;

  it.each([
    [[], 'timedTarget.programs must not be empty'],
    [[{ ...first, exposures: [] }], `Timed target program ${first.id} requires an exposure`],
    [[first, { ...first, label: ' ' }], `Timed target program ${first.id} label is required`],
    [[first, { ...first, loadPreparationSeconds: 0 }], 'timedTarget.programs must have unique IDs'],
    [
      programs.filter((program) => program !== first),
      'Stage PRECISION_STAGE references an unavailable SIGHTING timed target program',
    ],
    [[first], 'Stage PRECISION_STAGE references an unavailable MATCH timed target program'],
    [
      [...programs, { ...first, id: 'UNUSED' }],
      'Timed target program UNUSED is not referenced by the course of fire or Final command script',
    ],
  ] as const)('reports the first error in program or reference order (%#)', (programs, message) => {
    expect(() => defineRulePack(withTiming(ISSF_2026_P25, { programs }))).toThrow(new Error(message));
  });
});

describe('timed target recovery validation', () => {
  const recovery = ISSF_2026_P25.capabilities.timedTarget!.recovery;
  if (recovery.procedure !== 'QUALIFICATION') throw new Error('P25 Qualification recovery required');
  const { interruption, targetFailure } = recovery;
  if (!targetFailure) throw new Error('P25 target failure procedure required');
  const precision = interruption.stages[0]!;
  const invalidCompletion = {
    ...precision,
    seriesRecovery: {
      treatment: 'COMPLETE_REMAINING_SHOTS',
      completion: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 0 },
    },
  } as const;

  it.each([
    [{ interruption: { ...interruption, stages: [] } }, 'Qualification timed-target recovery requires a stage rule'],
    [
      { interruption: { ...interruption, stages: [precision, precision] } },
      'Qualification timed-target recovery stage IDs must be unique',
    ],
    [
      { interruption: { ...interruption, stages: [precision] } },
      'Timed MATCH stage RAPID_FIRE_STAGE requires a Qualification recovery rule',
    ],
    [
      { interruption: { ...interruption, stages: [invalidCompletion] } },
      'Timed-target recovery stage PRECISION_STAGE secondsPerShot must be a positive integer',
    ],
    [
      { targetFailure: { ...targetFailure, stages: [precision, precision] } },
      'Target failure stages must match the timed MATCH stages',
    ],
    [{ targetFailure: { ...targetFailure, ruleReferences: [] } }, 'Target failure rule references are required'],
    [
      { targetFailure: { ...targetFailure, stages: [invalidCompletion, targetFailure.stages[1]!] } },
      'targetFailure.secondsPerShot must be a positive integer',
    ],
    [{ ruleReferences: [] }, 'timedTarget.recovery.ruleReferences must not be empty'],
  ] as const)(
    'retains the specific recovery error before general references are checked (%#)',
    (overrides, message) => {
      const pack = withTiming(ISSF_2026_P25, { recovery: { ...recovery, ruleReferences: [], ...overrides } });
      expect(() => defineRulePack(pack)).toThrow(new Error(message));
      expect(Object.isFrozen(pack)).toBe(false);
    },
  );

  it.each([{ notification: 'UNKNOWN' }, { seriesRepeatAllowed: true }])(
    'checks the complaint policy of an imported rule set (%#)',
    (invalid) => {
      const copy = structuredClone(recovery);
      Object.assign(copy.missingShotComplaints![0]!, invalid);
      expect(() => defineRulePack(withTiming(ISSF_2026_P25, { recovery: copy }))).toThrow(
        'Invalid missing-shot notification or repeat policy',
      );
    },
  );

  it('rejects a Qualification recovery procedure in a Final', () => {
    expect(() => defineRulePack(withTiming(ISSF_2026_P25_FINAL, { recovery }))).toThrow(
      'Qualification timed-target recovery requires a Qualification Rule Pack',
    );
  });

  it('accepts an older definition without optional target failure and complaint procedures', () => {
    const { targetFailure: _failure, missingShotComplaints: _complaints, ...legacy } = recovery;
    expect(defineRulePack(withTiming(ISSF_2026_P25, { recovery: legacy })).capabilities.timedTarget!.recovery).toBe(
      legacy,
    );
  });
});
