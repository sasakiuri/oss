// SPDX-License-Identifier: MIT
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
