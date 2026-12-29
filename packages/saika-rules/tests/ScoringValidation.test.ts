// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { defineRulePack, ISSF_2026_AP60, ISSF_2026_AR60, ISSF_2026_AR60_FINAL, RulePackRegistry } from '../src';

describe('scoring and ranking validation', () => {
  it.each([
    [ISSF_2026_AR60, { precision: 0 }, 'precision'],
    [ISSF_2026_AP60, { precision: 1 }, 'precision'],
    [ISSF_2026_AR60, { precision: '1' }, 'precision'],
    [ISSF_2026_AP60, { mode: 'UNKNOWN' }, 'mode'],
  ] as const)('rejects a scoring mode or precision that Director and Lane cannot share ($1)', (pack, change, field) => {
    const invalid = structuredClone(pack);
    Object.assign(invalid.capabilities.scoring, change);
    expect(() => new RulePackRegistry([invalid])).toThrow(`scoring.${field}`);
  });

  it.each([
    [ISSF_2026_AR60, 'ISSF_6_15_1_FULL_RING'],
    [ISSF_2026_AP60, 'ISSF_6_15_1_DECIMAL_RIFLE'],
    [ISSF_2026_AR60, 'UNKNOWN'],
    [ISSF_2026_AP60, 'FINAL_SCORE'],
    [ISSF_2026_AR60_FINAL, 'ISSF_6_15_1_DECIMAL_RIFLE'],
  ] as const)('rejects a ranking strategy incompatible with the round or scoring (%# · $1)', (pack, strategy) => {
    const invalid = structuredClone(pack);
    Object.assign(invalid.capabilities.ranking, { strategy });
    expect(() => defineRulePack(invalid)).toThrow('ranking.strategy');
  });

  it.each([
    [ISSF_2026_AR60, 'minimumShotScore', -0.1],
    [ISSF_2026_AR60, 'minimumShotScore', '0'],
    [ISSF_2026_AR60, 'minimumShotScore', NaN],
    [ISSF_2026_AP60, 'minimumShotScore', 0.5],
    [ISSF_2026_AP60, 'maximumSeriesScore', 0],
    [ISSF_2026_AP60, 'maximumSeriesScore', Infinity],
    [ISSF_2026_AR60, 'maximumSeriesScore', '109'],
    [ISSF_2026_AR60, 'maximumSeriesScore', 100.01],
    [ISSF_2026_AR60, 'maximumSeriesScore', Number.MAX_SAFE_INTEGER],
  ] as const)('rejects an unrepresentable score limit ($1 = $2)', (pack, field, value) => {
    const invalid = structuredClone(pack);
    Object.assign(invalid.capabilities.scoring, { [field]: value });
    expect(() => defineRulePack(invalid)).toThrow(`scoring.${field}`);
  });

  it('checks the order of the limits without rounding a fractional score to a whole point', () => {
    const pack = structuredClone(ISSF_2026_AR60);
    Object.assign(pack.capabilities.scoring, { minimumShotScore: 0.2, maximumSeriesScore: 0.1 });
    expect(() => defineRulePack(pack)).toThrow('scoring.maximumSeriesScore');
    Object.assign(pack.capabilities.scoring, { minimumShotScore: 0.1, maximumSeriesScore: 10.9 });
    expect(defineRulePack(pack)).toBe(pack);
  });
});
