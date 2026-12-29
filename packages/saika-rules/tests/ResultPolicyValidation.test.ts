// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { defineRulePack, ISSF_2026_AR60, RulePackRegistry } from '../src';

describe('result verification and publication settings', () => {
  it.each(['topIndividualResults', 'topTeamResultsWhenPublished'] as const)(
    'requires a non-negative, safe integer for %s before selecting ranked rows',
    (field) => {
      for (const value of [-1, 1.5, '3', undefined, NaN, Number.MAX_SAFE_INTEGER + 1]) {
        const pack = structuredClone(ISSF_2026_AR60);
        Object.assign(pack.capabilities.verification!, { [field]: value });
        expect(() => new RulePackRegistry([pack])).toThrow(`verification.${field}`);
      }
    },
  );

  it('allows either count to be zero', () => {
    const pack = structuredClone(ISSF_2026_AR60);
    Object.assign(pack.capabilities.verification!, { topIndividualResults: 0, topTeamResultsWhenPublished: 0 });
    expect(defineRulePack(pack)).toBe(pack);
  });

  it.each<[string, unknown, string]>([
    ['verification', null, 'verification.topIndividualResults'],
    ['publication', false, 'publication.preliminaryRequired'],
    [
      'publication',
      { preliminaryRequired: 'false', scoreProtestWindowSeconds: 600 },
      'publication.preliminaryRequired',
    ],
  ])('rejects a malformed %s policy', (name, value, message) => {
    const pack = structuredClone(ISSF_2026_AR60);
    Object.assign(pack.capabilities, { [name]: value });
    expect(() => defineRulePack(pack)).toThrow(message);
  });

  it.each([0, -1, 0.5, Number.MAX_SAFE_INTEGER, 8_640_000_000_001, 260_000_000_000])(
    'rejects an unusable protest window of %s seconds at registration',
    (scoreProtestWindowSeconds) => {
      const pack = structuredClone(ISSF_2026_AR60);
      Object.assign(pack.capabilities.publication!, { scoreProtestWindowSeconds });
      expect(() => defineRulePack(pack)).toThrow('publication.scoreProtestWindowSeconds');
    },
  );
  it('allows a deadline up to the last whole second of a four-digit UTC year', () => {
    const pack = structuredClone(ISSF_2026_AR60);
    const scoreProtestWindowSeconds =
      (Date.parse('9999-12-31T23:59:59Z') - Date.parse(pack.authority.effectiveFrom)) / 1000;
    Object.assign(pack.capabilities.publication!, { scoreProtestWindowSeconds });
    expect(defineRulePack(pack)).toBe(pack);
  });
});
