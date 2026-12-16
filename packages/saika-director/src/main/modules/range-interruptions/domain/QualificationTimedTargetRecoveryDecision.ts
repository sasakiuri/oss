import { deepFreeze, jsonCopy } from '@/main/domain/freeze';
import { frozenRecord } from '@/main/domain/frozenRecord';
import type {
  QualificationTimedTargetInterruptionRecommendation,
  QualificationTimedTargetSeriesRecoveryRecommendation,
} from '@sasakiuri/saika-rules';
import { nonNegativeInteger, optionalText, positiveInteger, requiredText, validDate } from '@/main/domain/guards';
import { qualificationRecoveryOutstanding } from '@/shared/rangeInterruptionLifecycle';

import type { QualificationRecoveryExecutionRecord } from './QualificationRecoveryExecution';
import type { QualificationRecoverySettlementRecord } from './QualificationRecoverySettlement';

export interface QualificationTimedTargetAuthorizedRecovery {
  readonly extraSightingSeriesShots: number;
  readonly minimumPauseAfterSightingSeconds?: number;
  readonly seriesRecovery: QualificationTimedTargetSeriesRecoveryRecommendation;
}

/** The recorded fields of an official Qualification timed-target recovery decision. */
interface QualificationTimedTargetRecoveryDecisionFields {
  readonly id: string;
  readonly caseId: string;
  readonly supersedesDecisionId: string | null;
  readonly recommendation: QualificationTimedTargetInterruptionRecommendation;
  readonly authorizedRecovery: QualificationTimedTargetAuthorizedRecovery;
  readonly followsRecommendation: boolean;
  readonly statement: string;
  readonly officialName: string;
  readonly incidentReportReference: string;
  readonly ruleReference: string;
  readonly decidedAt: Date;
  readonly recordedAt: Date;
}

export class QualificationTimedTargetRecoveryDecision extends frozenRecord<QualificationTimedTargetRecoveryDecisionFields>() {
  private constructor(fields: QualificationTimedTargetRecoveryDecisionFields) {
    super(fields);
  }

  static create(props: {
    id?: string;
    caseId: string;
    supersedesDecisionId?: string;
    recommendation: QualificationTimedTargetInterruptionRecommendation;
    authorizedRecovery: QualificationTimedTargetAuthorizedRecovery;
    statement: string;
    officialName: string;
    incidentReportReference: string;
    ruleReference: string;
    decidedAt?: Date;
    recordedAt?: Date;
  }): QualificationTimedTargetRecoveryDecision {
    const recommendation = deepFreeze(jsonCopy(props.recommendation));
    const authorizedRecovery = validateAuthorizedRecovery(props.authorizedRecovery);
    return new QualificationTimedTargetRecoveryDecision({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      supersedesDecisionId: optionalText(props.supersedesDecisionId),
      recommendation,
      authorizedRecovery,
      followsRecommendation: authorizationMatchesRecommendation(authorizedRecovery, recommendation),
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      incidentReportReference: requiredText(props.incidentReportReference, 'incidentReportReference'),
      ruleReference: requiredText(props.ruleReference, 'ruleReference'),
      decidedAt: validDate(props.decidedAt ?? new Date(), 'decidedAt'),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
    });
  }

  static reconstruct(props: QualificationTimedTargetRecoveryDecisionFields): QualificationTimedTargetRecoveryDecision {
    const value = QualificationTimedTargetRecoveryDecision.create({
      id: props.id,
      caseId: props.caseId,
      ...(props.supersedesDecisionId ? { supersedesDecisionId: props.supersedesDecisionId } : {}),
      recommendation: props.recommendation,
      authorizedRecovery: props.authorizedRecovery,
      statement: props.statement,
      officialName: props.officialName,
      incidentReportReference: props.incidentReportReference,
      ruleReference: props.ruleReference,
      decidedAt: props.decidedAt,
      recordedAt: props.recordedAt,
    });
    if (value.followsRecommendation !== props.followsRecommendation) {
      throw new Error(`Stored Qualification recovery decision ${props.id} has inconsistent recommendation state`);
    }
    return value;
  }
}

function validateAuthorizedRecovery(
  input: QualificationTimedTargetAuthorizedRecovery,
): QualificationTimedTargetAuthorizedRecovery {
  const value = jsonCopy(input);
  nonNegativeInteger(value.extraSightingSeriesShots, 'extraSightingSeriesShots');
  if (value.minimumPauseAfterSightingSeconds !== undefined) {
    nonNegativeInteger(value.minimumPauseAfterSightingSeconds, 'minimumPauseAfterSightingSeconds');
    if (value.minimumPauseAfterSightingSeconds > 0 && value.extraSightingSeriesShots === 0)
      throw new Error('A sighting pause requires an authorized sighting series');
  }
  const recovery = value.seriesRecovery;
  switch (recovery.treatment) {
    case 'KEEP_RECORDED_SERIES':
      if (recovery.shotsToFire !== 0 || recovery.execution !== null) {
        throw new Error('KEEP_RECORDED_SERIES must not authorize recovery shots');
      }
      break;
    case 'ANNUL_AND_REPEAT':
      positiveInteger(recovery.shotsToFire, 'seriesRecovery.shotsToFire');
      if (recovery.execution.mode !== 'SAME_TIMED_TARGET_PROGRAM') {
        throw new Error('ANNUL_AND_REPEAT must use the same timed-target program');
      }
      break;
    case 'COMPLETE_REMAINING_SHOTS':
      nonNegativeInteger(recovery.shotsToFire, 'seriesRecovery.shotsToFire');
      if (recovery.execution.mode === 'SECONDS_PER_SHOT') {
        positiveInteger(recovery.execution.secondsPerShot, 'seriesRecovery.execution.secondsPerShot');
        if (recovery.execution.totalSeconds !== recovery.execution.secondsPerShot * recovery.shotsToFire) {
          throw new Error('seriesRecovery.execution.totalSeconds must equal secondsPerShot multiplied by shotsToFire');
        }
      }
      break;
  }
  return deepFreeze(value);
}

function authorizationMatchesRecommendation(
  authorized: QualificationTimedTargetAuthorizedRecovery,
  recommendation: QualificationTimedTargetInterruptionRecommendation,
): boolean {
  return (
    authorized.extraSightingSeriesShots === recommendation.extraSighting.shots &&
    (authorized.minimumPauseAfterSightingSeconds ?? 0) === (recommendation.minimumPauseAfterSightingSeconds ?? 0) &&
    JSON.stringify(authorized.seriesRecovery) === JSON.stringify(recommendation.seriesRecovery)
  );
}

/**
 * Throws unless the latest recovery decision was carried out: its retain-series settlement applied, or its
 * series recovery adjudicated. A Qualification timed-target interruption closes only after that.
 */
export function assertQualificationRecoveryCarriedOut(
  decisions: readonly QualificationTimedTargetRecoveryDecision[],
  executions: readonly QualificationRecoveryExecutionRecord[],
  settlements: readonly QualificationRecoverySettlementRecord[],
): void {
  switch (qualificationRecoveryOutstanding(decisions, executions, settlements)) {
    case 'DECISION':
      throw new Error('Record an official Qualification recovery decision before closing this interruption');
    case 'SETTLEMENT':
      throw new Error('Apply the Qualification retain-series settlement before closing this interruption');
    case 'SERIES_ADJUDICATION':
      throw new Error('Adjudicate the authorized Qualification series recovery before closing this interruption');
    case null:
      return;
  }
}
