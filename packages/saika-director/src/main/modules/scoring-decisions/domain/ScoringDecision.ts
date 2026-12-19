import { frozenRecord } from '@/main/domain/frozenRecord';
import { deductionTargetIssue, type ScoringApplicationPolicy } from '@/shared/scoringDecisionTargets';
import type { ResultScope } from '@/shared/ipc/contracts';
import { optionalText, requiredText } from '@/main/domain/guards';
import { CLASSIFICATION_CODES } from '@/shared/ipc/contracts/athleteSanctions.contract';
import { SCORING_DECISION_TYPES } from '@/shared/ipc/contracts/scoringDecisions.contract';
import { withoutReversed } from '@/main/domain/withoutReversed';

export type ScoringDecisionType = (typeof SCORING_DECISION_TYPES)[number];
export type ScoringClassificationCode = (typeof CLASSIFICATION_CODES)[number];

export interface ScoringDecisionTarget {
  eventId: string;
  participantId: string;
  relayNumber: number;
  resultScope: ResultScope;
  resultIdAtDecision: string;
  sourceCompetitionId: string | null;
}

export interface CreateScoringDecisionProps extends ScoringDecisionTarget {
  id?: string;
  type: Exclude<ScoringDecisionType, 'REVOCATION'>;
  applicationPolicy: ScoringApplicationPolicy;
  pointsX10?: number;
  seriesIndex?: number;
  shotIndex?: number;
  classificationCode?: ScoringClassificationCode;
  ruleReference: string;
  incidentReportNumber?: string;
  publicRemark: string;
  internalNote?: string;
  officialName: string;
  decidedAt?: Date;
}

interface ScoringDecisionFields extends ScoringDecisionTarget {
  readonly id: string;
  readonly type: ScoringDecisionType;
  readonly applicationPolicy: ScoringApplicationPolicy;
  readonly pointsX10: number | null;
  readonly seriesIndex: number | null;
  readonly shotIndex: number | null;
  readonly classificationCode: ScoringClassificationCode | null;
  readonly ruleReference: string;
  readonly incidentReportNumber: string | null;
  readonly publicRemark: string;
  readonly internalNote: string | null;
  readonly officialName: string;
  readonly decidedAt: Date;
  readonly reversesDecisionId: string | null;
}

/** Immutable, append-only official scoring judgement. */
export class ScoringDecision extends frozenRecord<ScoringDecisionFields>() {
  private constructor(fields: ScoringDecisionFields) {
    super(fields);
  }

  static create(props: CreateScoringDecisionProps): ScoringDecision {
    validateCommon(props);
    validateApplication(props);
    return new ScoringDecision({
      id: props.id ?? crypto.randomUUID(),
      eventId: props.eventId,
      participantId: props.participantId,
      relayNumber: props.relayNumber,
      resultScope: props.resultScope,
      resultIdAtDecision: props.resultIdAtDecision,
      sourceCompetitionId: props.sourceCompetitionId,
      type: props.type,
      applicationPolicy: props.applicationPolicy,
      pointsX10: props.pointsX10 ?? null,
      seriesIndex: props.seriesIndex ?? null,
      shotIndex: props.shotIndex ?? null,
      classificationCode: props.classificationCode ?? null,
      ruleReference: props.ruleReference.trim(),
      incidentReportNumber: optionalText(props.incidentReportNumber),
      publicRemark: props.publicRemark.trim(),
      internalNote: optionalText(props.internalNote),
      officialName: props.officialName.trim(),
      decidedAt: new Date((props.decidedAt ?? new Date()).getTime()),
      reversesDecisionId: null,
    });
  }

  static createRevocation(
    props: ScoringDecisionTarget & {
      reversesDecisionId: string;
      ruleReference: string;
      incidentReportNumber?: string;
      reason: string;
      internalNote?: string;
      officialName: string;
      decidedAt?: Date;
    },
  ): ScoringDecision {
    validateCommon({ ...props, publicRemark: props.reason });
    requiredText(props.reversesDecisionId, 'reversesDecisionId');
    return new ScoringDecision({
      id: crypto.randomUUID(),
      eventId: props.eventId,
      participantId: props.participantId,
      relayNumber: props.relayNumber,
      resultScope: props.resultScope,
      resultIdAtDecision: props.resultIdAtDecision,
      sourceCompetitionId: props.sourceCompetitionId,
      type: 'REVOCATION',
      applicationPolicy: 'NONE',
      pointsX10: null,
      seriesIndex: null,
      shotIndex: null,
      classificationCode: null,
      ruleReference: props.ruleReference.trim(),
      incidentReportNumber: optionalText(props.incidentReportNumber),
      publicRemark: props.reason.trim(),
      internalNote: optionalText(props.internalNote),
      officialName: props.officialName.trim(),
      decidedAt: new Date((props.decidedAt ?? new Date()).getTime()),
      reversesDecisionId: props.reversesDecisionId,
    });
  }

  static reconstruct(data: ScoringDecisionFields): ScoringDecision {
    return new ScoringDecision(data);
  }
}

function validateCommon(props: {
  eventId: string;
  participantId: string;
  relayNumber: number;
  resultScope: ResultScope;
  resultIdAtDecision: string;
  sourceCompetitionId: string | null;
  ruleReference: string;
  publicRemark: string;
  officialName: string;
  decidedAt?: Date;
}): void {
  if (!Number.isInteger(props.relayNumber) || props.relayNumber < 1) throw new Error('relayNumber must be positive');
  if (props.eventId.trim().length === 0 || props.participantId.trim().length === 0) {
    throw new Error('A decision target is required');
  }
  requiredText(props.resultIdAtDecision, 'resultIdAtDecision');
  requiredText(props.ruleReference, 'ruleReference');
  requiredText(props.publicRemark, 'publicRemark');
  requiredText(props.officialName, 'officialName');
  if (props.decidedAt !== undefined && !Number.isFinite(props.decidedAt.getTime())) {
    throw new Error('decidedAt must be valid');
  }
}

function validateApplication(props: CreateScoringDecisionProps): void {
  const validSeriesIndex =
    props.seriesIndex !== undefined && Number.isInteger(props.seriesIndex) && props.seriesIndex >= 0;
  const validShotIndex = props.shotIndex !== undefined && Number.isInteger(props.shotIndex) && props.shotIndex >= 0;

  if (props.type === 'DEDUCTION') {
    if (!Number.isInteger(props.pointsX10) || (props.pointsX10 ?? 0) <= 0) {
      throw new Error('A deduction requires positive integer pointsX10');
    }
    const issue = deductionTargetIssue(props);
    if (issue) throw new Error(issue.message);
  } else if (props.type === 'ANNUL_SHOT' || props.type === 'MARK_MISS') {
    if (props.applicationPolicy !== 'SPECIFIC_SHOT' || !validSeriesIndex || !validShotIndex) {
      throw new Error(`${props.type} requires a specific shot and series`);
    }
  } else if (props.type === 'DISQUALIFICATION') {
    if (props.applicationPolicy !== 'NONE' || props.classificationCode === undefined) {
      throw new Error('A disqualification requires a classification code and no score application policy');
    }
  } else if (props.applicationPolicy !== 'NONE') {
    throw new Error(`${props.type} does not accept a score application policy`);
  }

  if (props.type !== 'DEDUCTION' && props.pointsX10 !== undefined) {
    throw new Error('pointsX10 is only valid for deductions');
  }
  if (props.type !== 'DISQUALIFICATION' && props.classificationCode !== undefined) {
    throw new Error('classificationCode is only valid for disqualification');
  }
}

/** Orders decisions by decision time, then by ID for decisions made at the same time. */
export function compareDecisionOrder(left: ScoringDecision, right: ScoringDecision): number {
  const timeDifference = left.decidedAt.getTime() - right.decidedAt.getTime();
  return timeDifference === 0 ? left.id.localeCompare(right.id) : timeDifference;
}

/** Returns current decisions without erasing the append-only revocation history. */
export function getActiveScoringDecisions(decisions: readonly ScoringDecision[]): ScoringDecision[] {
  return withoutReversed(decisions, {
    reverses: (decision) => (decision.type === 'REVOCATION' ? decision.reversesDecisionId : null),
    isActive: (decision) => decision.type !== 'REVOCATION',
  });
}
