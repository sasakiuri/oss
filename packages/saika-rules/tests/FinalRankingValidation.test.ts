// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  defineRulePack,
  ISSF_2026_AR60_FINAL,
  ISSF_2026_ARMIX_FINAL,
  ISSF_2026_R3P_FINAL,
  RulePackRegistry,
  type RulePack,
} from '../src';

function withRanking(pack: RulePack, changes: Partial<RulePack['capabilities']['ranking']>): RulePack {
  return { ...pack, capabilities: { ...pack.capabilities, ranking: { ...pack.capabilities.ranking, ...changes } } };
}

describe('Final ranking validation', () => {
  const gates = ISSF_2026_R3P_FINAL.capabilities.ranking.finalCheckpoints!;
  it.each([
    ['empty', []],
    ['reversed at the same shot', [gates[1]!, gates[0]!, ...gates.slice(2)]],
    ['missing an intermediate rank', [gates[0]!, ...gates.slice(2)]],
    ['missing the runner-up', gates.slice(0, -1)],
    ['missing the first rank of the starting field', gates.slice(1)],
    ['larger than the starting field', [{ rank: 9, afterMatchShot: 30 }, ...gates]],
    ['duplicate', [gates[0]!, gates[0]!, ...gates.slice(2)]],
    ['skipped rank', [...gates.slice(0, -1), { rank: 1, afterMatchShot: 35 }]],
  ] as const)('rejects an unusable explicit schedule (%s) before registration', (_name, finalCheckpoints) => {
    const registry = new RulePackRegistry();
    expect(() => registry.register(withRanking(ISSF_2026_R3P_FINAL, { finalCheckpoints }))).toThrow(
      'ranking.finalCheckpoints',
    );
    expect(registry.getAll()).toEqual([]);
  });

  it('allows consecutive ranks decided at the same shot and counts pairs by team', () => {
    expect(defineRulePack(ISSF_2026_R3P_FINAL)).toBe(ISSF_2026_R3P_FINAL);
    const fourTeams = [
      { rank: 4, afterMatchShot: 18 },
      { rank: 3, afterMatchShot: 21 },
      { rank: 2, afterMatchShot: 24 },
    ];
    const mixed = withRanking(ISSF_2026_ARMIX_FINAL, { finalCheckpoints: fourTeams });
    expect(defineRulePack(mixed)).toBe(mixed);
    expect(() => defineRulePack(withRanking(mixed, { finalCheckpoints: fourTeams.slice(1) }))).toThrow(
      'ranking.finalCheckpoints',
    );
  });

  it('keeps the entire sequence when the maximum field is unspecified', () => {
    const pack = structuredClone(ISSF_2026_R3P_FINAL);
    Object.assign(pack.capabilities.courseOfFire, { maximumParticipants: undefined });
    expect(defineRulePack(pack)).toBe(pack);
    expect(() => defineRulePack(withRanking(pack, { finalCheckpoints: [] }))).toThrow('ranking.finalCheckpoints');
    expect(() => defineRulePack(withRanking(pack, { finalCheckpoints: gates.slice(0, -1) }))).toThrow(
      'ranking.finalCheckpoints',
    );
  });

  it.each([-1, 0.5, NaN, Infinity, 25])(
    'rejects a first stage length of %s even with derived checkpoints',
    (stage1Shots) => {
      expect(() => defineRulePack(withRanking(ISSF_2026_AR60_FINAL, { stage1Shots }))).toThrow('ranking.stage1Shots');
    },
  );

  it.each([0, 24])('accepts a stage boundary at shot %i', (stage1Shots) => {
    const pack = withRanking(ISSF_2026_AR60_FINAL, { stage1Shots });
    expect(defineRulePack(pack)).toBe(pack);
  });
});
