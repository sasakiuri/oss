// SPDX-License-Identifier: Apache-2.0
export const SCORING_DECISION_TYPES = [
  'DEDUCTION',
  'ANNUL_SHOT',
  'MARK_MISS',
  'WARNING',
  'DISQUALIFICATION',
  'REMARK',
  'MALFUNCTION',
  'EXTRA_TIME',
  'REPEAT_SHOT',
  'REPEAT_SERIES',
  'REVOCATION',
] as const;

export type ScoringDecisionType = (typeof SCORING_DECISION_TYPES)[number];

type DecisionType = ScoringDecisionType;

const effects = {
  DEDUCTION: 'DEDUCTION',
  ANNUL_SHOT: 'ZERO_SHOT',
  MARK_MISS: 'ZERO_SHOT',
  DISQUALIFICATION: 'DISQUALIFICATION',
  WARNING: 'RECORD',
  REMARK: 'RECORD',
  MALFUNCTION: 'RECORD',
  EXTRA_TIME: 'RECORD',
  REPEAT_SHOT: 'RECORD',
  REPEAT_SERIES: 'RECORD',
  REVOCATION: 'REVOCATION',
} as const satisfies Record<DecisionType, 'DEDUCTION' | 'ZERO_SHOT' | 'DISQUALIFICATION' | 'RECORD' | 'REVOCATION'>;

const incidentReportRequired = {
  DEDUCTION: true,
  ANNUL_SHOT: true,
  MARK_MISS: true,
  WARNING: true,
  DISQUALIFICATION: true,
  REMARK: false,
  MALFUNCTION: true,
  EXTRA_TIME: true,
  REPEAT_SHOT: true,
  REPEAT_SERIES: true,
  REVOCATION: false,
} as const satisfies Record<DecisionType, boolean>;

export function scoringDecisionEffect(type: DecisionType) {
  return effects[type];
}

export function requiresIncidentReport(type: DecisionType): boolean {
  return incidentReportRequired[type];
}

export function affectsFinalPlacement({ type }: { type: DecisionType }): boolean {
  const effect = scoringDecisionEffect(type);
  return effect === 'DEDUCTION' || effect === 'DISQUALIFICATION' || effect === 'ZERO_SHOT';
}

export const SCORING_APPLICATION_POLICIES = [
  'NONE',
  'SPECIFIC_SHOT',
  'LOWEST_SHOT_IN_SERIES',
  'SERIES_TOTAL',
  'RESULT_TOTAL',
] as const;
export type ScoringApplicationPolicy = (typeof SCORING_APPLICATION_POLICIES)[number];

export function isAggregateDeduction(policy: ScoringApplicationPolicy) {
  return policy === 'SERIES_TOTAL' || policy === 'RESULT_TOTAL';
}

export function deductionTargetIssue({
  applicationPolicy,
  seriesIndex,
  shotIndex,
}: {
  applicationPolicy: ScoringApplicationPolicy;
  seriesIndex?: number;
  shotIndex?: number;
}) {
  if (!SCORING_APPLICATION_POLICIES.includes(applicationPolicy) || applicationPolicy === 'NONE')
    return { field: 'applicationPolicy', message: 'Select a deduction policy' };
  if (isAggregateDeduction(applicationPolicy) && shotIndex !== undefined)
    return { field: 'shotIndex', message: 'A series or result total deduction cannot name an individual shot' };
  if (applicationPolicy === 'RESULT_TOTAL')
    return seriesIndex === undefined
      ? null
      : { field: 'seriesIndex', message: 'A result total deduction cannot name a series' };
  if (!Number.isInteger(seriesIndex) || seriesIndex === undefined || seriesIndex < 0)
    return { field: 'seriesIndex', message: 'A deduction series is required' };
  if (
    applicationPolicy === 'SPECIFIC_SHOT' &&
    (!Number.isInteger(shotIndex) || shotIndex === undefined || shotIndex < 0)
  )
    return { field: 'shotIndex', message: 'A target shot is required' };
  return null;
}
