import type { EQUIPMENT_CONTROL_OUTCOMES } from './ipc/contracts/postCompetitionEquipmentControl.contract';
import type { PostCompetitionEquipmentCheckDto } from './ipc/contracts';
export function isConfirmedFailure(status: PostCompetitionEquipmentCheckDto['status']): boolean {
  return status === 'FAILED_CONFIRMED' || status === 'DID_NOT_REPORT_CONFIRMED';
}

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
