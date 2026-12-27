// SPDX-License-Identifier: Apache-2.0
export const EQUIPMENT_CONTROL_OUTCOMES = ['PASSED', 'FAILED', 'DID_NOT_REPORT'] as const;

export const EQUIPMENT_CONTROL_SELECTION_BASES = [
  'RANDOM_DRAW',
  'TARGETED_CREDIBLE_EVIDENCE',
  'QUALIFICATION_FINALIST_TOP_10',
  'PISTOL_TRIGGER_RANDOM_DRAW',
] as const;

type EquipmentTestIssue = 'itemsRequired' | 'itemsForbidden' | 'judgeRequired' | 'judgeNotApplicable';

/** Checks the relationships between fields after each caller validates individual values. */
export function equipmentTestIssues(test: {
  outcome: (typeof EQUIPMENT_CONTROL_OUTCOMES)[number];
  testedItems: readonly string[];
  clothingOrTapingCheck: boolean;
  sameGenderJudgeAvailable: boolean | null;
}): EquipmentTestIssue[] {
  const issues: EquipmentTestIssue[] = [];
  if (test.outcome === 'DID_NOT_REPORT') {
    if (test.testedItems.length > 0) issues.push('itemsForbidden');
  } else if (test.testedItems.length === 0) issues.push('itemsRequired');
  if (test.clothingOrTapingCheck) {
    if (test.sameGenderJudgeAvailable !== true) issues.push('judgeRequired');
  } else if (test.sameGenderJudgeAvailable !== null) issues.push('judgeNotApplicable');
  return issues;
}
