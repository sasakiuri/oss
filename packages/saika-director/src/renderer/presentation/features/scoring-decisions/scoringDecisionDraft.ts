// SPDX-License-Identifier: Apache-2.0
import type { AddScoringDecisionPayload, RevokeScoringDecisionPayload } from '@/shared/ipc/contracts';
import {
  scoringDecisionEffect,
  isAggregateDeduction,
  type ScoringApplicationPolicy,
} from '@/shared/scoringDecisionTargets';

export type AddDecisionType = AddScoringDecisionPayload['type'];
export type DeductionPolicy = Exclude<ScoringApplicationPolicy, 'NONE'>;
type ResultScope = AddScoringDecisionPayload['resultScope'];

export const DECISION_OPTIONS: Array<{ value: AddDecisionType; label: string }> = [
  { value: 'DEDUCTION', label: 'Point deduction' },
  { value: 'ANNUL_SHOT', label: 'Annul shot' },
  { value: 'MARK_MISS', label: 'Mark miss' },
  { value: 'WARNING', label: 'Warning' },
  { value: 'MALFUNCTION', label: 'Malfunction' },
  { value: 'EXTRA_TIME', label: 'Extra time' },
  { value: 'REPEAT_SHOT', label: 'Repeated shot' },
  { value: 'REPEAT_SERIES', label: 'Repeated series' },
  { value: 'REMARK', label: 'Remark only' },
];

/**
 * The decision the official is entering. Series and shot numbers count from 1. The rule reference, the incident
 * report, the internal note and the official also attribute a revocation.
 */
export interface ScoringDecisionDraft {
  readonly type: AddDecisionType;
  readonly policy: DeductionPolicy;
  readonly points: string;
  readonly seriesNumber: string;
  readonly shotNumber: string;
  readonly ruleReference: string;
  readonly incidentReportNumber: string;
  readonly publicRemark: string;
  readonly internalNote: string;
  readonly officialName: string;
}

const defaultPoints = '2.0';

function defaultRuleReference(resultScope: ResultScope): string {
  return resultScope === 'FINAL' ? '6.17 / 6.14.6' : '6.14.6 / 6.14.7';
}

export function initialDraft(resultScope: ResultScope): ScoringDecisionDraft {
  return {
    type: 'DEDUCTION',
    policy: 'LOWEST_SHOT_IN_SERIES',
    points: defaultPoints,
    seriesNumber: '1',
    shotNumber: '1',
    ruleReference: defaultRuleReference(resultScope),
    incidentReportNumber: '',
    publicRemark: '',
    internalNote: '',
    officialName: '',
  };
}

/** The targets a decision names, and the application policy it is recorded with. */
export function decisionTargets(type: AddDecisionType, policy: DeductionPolicy) {
  const effect = scoringDecisionEffect(type);
  const isShotDecision = effect === 'ZERO_SHOT';
  const applicationPolicy: AddScoringDecisionPayload['applicationPolicy'] = isShotDecision
    ? 'SPECIFIC_SHOT'
    : effect === 'DEDUCTION'
      ? policy
      : 'NONE';
  return {
    showSeries: (effect === 'DEDUCTION' && policy !== 'RESULT_TOTAL') || isShotDecision,
    showShot: isShotDecision || (effect === 'DEDUCTION' && policy === 'SPECIFIC_SHOT'),
    applicationPolicy,
  };
}

/**
 * The draft with another deduction policy. A shot deduction that becomes a series or result total deduction drops the
 * default rule reference and points, which apply to shot deductions; values the official entered stay.
 */
export function withDeductionPolicy(
  draft: ScoringDecisionDraft,
  selected: DeductionPolicy,
  resultScope: ResultScope,
): ScoringDecisionDraft {
  const becomesAggregate = isAggregateDeduction(selected) && !isAggregateDeduction(draft.policy);
  return {
    ...draft,
    ...(becomesAggregate && draft.ruleReference === defaultRuleReference(resultScope) && { ruleReference: '' }),
    ...(becomesAggregate && draft.points === defaultPoints && { points: '' }),
    policy: selected,
  };
}

/** The decision to append for the result. */
export function decisionPayload(
  draft: ScoringDecisionDraft,
  resultId: string,
  resultScope: ResultScope,
): AddScoringDecisionPayload {
  const { showSeries, showShot, applicationPolicy } = decisionTargets(draft.type, draft.policy);
  return {
    resultId,
    resultScope,
    type: draft.type,
    applicationPolicy,
    ruleReference: draft.ruleReference,
    publicRemark: draft.publicRemark,
    officialName: draft.officialName,
    ...(draft.incidentReportNumber.trim() ? { incidentReportNumber: draft.incidentReportNumber } : {}),
    ...(draft.internalNote.trim() ? { internalNote: draft.internalNote } : {}),
    ...(scoringDecisionEffect(draft.type) === 'DEDUCTION'
      ? { pointsX10: Math.round(Number.parseFloat(draft.points) * 10) }
      : {}),
    ...(showSeries ? { seriesIndex: Number.parseInt(draft.seriesNumber, 10) - 1 } : {}),
    ...(showShot ? { shotIndex: Number.parseInt(draft.shotNumber, 10) - 1 } : {}),
  };
}

/** The revocation of a decision, attributed like a new decision. */
export function revocationPayload(
  draft: ScoringDecisionDraft,
  decisionId: string,
  reason: string,
): RevokeScoringDecisionPayload {
  return {
    decisionId,
    ruleReference: draft.ruleReference,
    reason,
    officialName: draft.officialName,
    ...(draft.incidentReportNumber.trim() ? { incidentReportNumber: draft.incidentReportNumber } : {}),
    ...(draft.internalNote.trim() ? { internalNote: draft.internalNote } : {}),
  };
}
