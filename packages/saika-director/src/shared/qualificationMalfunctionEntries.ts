// SPDX-License-Identifier: Apache-2.0
export const QUALIFICATION_MALFUNCTION_ENTRY_TYPES = [
  'NOTE',
  'INSPECTION_RECORDED',
  'CLASSIFIED',
  'REPAIR_STARTED',
  'REPAIR_EXTENDED',
  'REPAIR_COMPLETED',
  'REMEDY_AUTHORIZED',
  'EXECUTION_RECORDED',
  'SCORE_SETTLED',
  'SCORE_REOPENED',
  'COMPLETED',
  'VOID',
] as const;

export const QUALIFICATION_MALFUNCTION_OFFICIAL_ROLES = [
  'RANGE_OFFICER',
  'CRO',
  'JURY_MEMBER',
  'RTS_OFFICER',
  'TECHNICAL_OFFICER',
] as const;

export const MALFUNCTION_SCORING_ROLES = ['RTS_OFFICER', 'JURY_MEMBER'] as const;
export type MalfunctionScoringRole = (typeof MALFUNCTION_SCORING_ROLES)[number];

export function isMalfunctionScoringRole(role: string): role is MalfunctionScoringRole {
  return MALFUNCTION_SCORING_ROLES.some((allowed) => role === allowed);
}

/** The form and entry validators agree on which fields apply. Each validates its own input representation. */
export function malfunctionEntryRequirements(type: (typeof QUALIFICATION_MALFUNCTION_ENTRY_TYPES)[number]) {
  const scoring = type === 'SCORE_SETTLED' || type === 'SCORE_REOPENED';
  return {
    classification: type === 'CLASSIFIED',
    remedy: type === 'REMEDY_AUTHORIZED',
    repair: type === 'REPAIR_EXTENDED',
    artifact: scoring || type === 'EXECUTION_RECORDED',
    scoring,
  };
}
