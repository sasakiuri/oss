// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { equipmentTestIssues } from '@/shared/equipmentControlStatus';

describe('Equipment test conditions', () => {
  it.each([
    ['PASSED', [], ['itemsRequired']],
    ['FAILED', [], ['itemsRequired']],
    ['DID_NOT_REPORT', ['Jacket'], ['itemsForbidden']],
    ['PASSED', ['Jacket'], []],
    ['FAILED', ['Jacket'], []],
    ['DID_NOT_REPORT', [], []],
  ] as const)('checks the items for %s with %j before reporting judge issues', (outcome, testedItems, items) => {
    const test = { outcome, testedItems };
    expect(equipmentTestIssues({ ...test, clothingOrTapingCheck: true, sameGenderJudgeAvailable: true })).toEqual(
      items,
    );
    expect(equipmentTestIssues({ ...test, clothingOrTapingCheck: false, sameGenderJudgeAvailable: null })).toEqual(
      items,
    );
    for (const sameGenderJudgeAvailable of [null, false]) {
      expect(equipmentTestIssues({ ...test, clothingOrTapingCheck: true, sameGenderJudgeAvailable })).toEqual([
        ...items,
        'judgeRequired',
      ]);
    }
    for (const sameGenderJudgeAvailable of [false, true]) {
      expect(equipmentTestIssues({ ...test, clothingOrTapingCheck: false, sameGenderJudgeAvailable })).toEqual([
        ...items,
        'judgeNotApplicable',
      ]);
    }
  });
});
