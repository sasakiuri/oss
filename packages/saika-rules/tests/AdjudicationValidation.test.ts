// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { defineRulePack, ISSF_2026_AR60, ISSF_2026_P25_FINAL, ISSF_2026_RFPM_FINAL, RulePackRegistry } from '../src';

describe('review and adjudication metadata', () => {
  it.each([null, false, { rules: [] }, { rules: 'review' }, { rules: [null] }])(
    'rejects invalid review records (%j)',
    (review) => {
      const pack = structuredClone(ISSF_2026_AR60);
      Object.assign(pack.capabilities, { firingWindowReview: review });
      expect(() => defineRulePack(pack)).toThrow('firingWindowReview');
    },
  );

  it('requires a known review category', () => {
    const pack = structuredClone(ISSF_2026_AR60);
    Object.assign(pack.capabilities.firingWindowReview!.rules[0]!, { kind: 'OTHER' });
    expect(() => new RulePackRegistry([pack])).toThrow('firingWindowReview.rules.kind');
  });

  it.each([null, false, { incidents: [] }, { incidents: {} }, { incidents: [null] }])(
    'requires Final incident records (%j)',
    (policy) => {
      const pack = structuredClone(ISSF_2026_RFPM_FINAL);
      Object.assign(pack.capabilities, { finalSeriesAdjudication: policy });
      expect(() => defineRulePack(pack)).toThrow('finalSeriesAdjudication');
    },
  );

  it.each([
    { kind: 'UNKNOWN' },
    { warningBeforePenalty: 'false' },
    { reviewGuidance: [] },
    { reviewGuidance: ['  '] },
    { reviewGuidance: 'missing list' },
    { consequences: [] },
    { consequences: 'unknown' },
    { consequences: [false] },
    { consequences: [null] },
  ])('rejects malformed incidents (%j)', (change) => {
    const pack = structuredClone(ISSF_2026_RFPM_FINAL);
    Object.assign(pack.capabilities.finalSeriesAdjudication!.incidents[0]!, change);
    expect(() => defineRulePack(pack)).toThrow('finalSeriesAdjudication');
  });

  it.each([
    ['DEDUCT', { when: 'SECOND_OR_LATER' }],
    ['DEDUCT', { unit: 'POINTS' }],
    ['DEDUCT', { amount: 0 }],
    ['DEDUCT', { sourceShotTreatment: 'DISCARD' }],
    ['DISQUALIFY', { when: 'FIRST_VIOLATION' }],
    ['DISQUALIFY', { classification: 'DNF' }],
    ['DISQUALIFY', { action: 'OTHER' }],
  ] as const)('validates each %s action and its fields (%j)', (action, change) => {
    const pack = structuredClone(ISSF_2026_P25_FINAL);
    const consequences = pack.capabilities.finalSeriesAdjudication!.incidents.flatMap(
      (incident) => incident.consequences,
    );
    Object.assign(
      consequences.find((item) => item.action === action)!,
      change,
    );
    const registry = new RulePackRegistry();
    expect(() => registry.register(pack)).toThrow('finalSeriesAdjudication');
    expect(registry.getAll()).toEqual([]);
  });
});
