import { frozenRecord } from '@/main/domain/frozenRecord';
import type { ResultScope } from '@/shared/ipc/contracts';
import type { CompetitionShotObservation } from '@/main/modules/mqtt';
import type { CaseEntryType } from '@/shared/caseLifecycle';
import { CASE_ENTRY_TYPES } from '@/shared/ipc/contracts/caseEntry.schema';
import { requiredText, optionalText, validDate } from '@/main/domain/guards';
import {
  IRREGULAR_SHOT_EVIDENCE_RELATIONS,
  IRREGULAR_SHOT_RESOLUTION_CODES,
} from '@/shared/ipc/contracts/irregularShotCases.contract';

export const FINAL_SERIES_IRREGULAR_SHOT_KINDS = [
  'LATE_OR_UNFIRED_SHOT',
  'MULTIPLE_SHOTS_SAME_TARGET',
  'READY_POSITION',
] as const;
export const IRREGULAR_SHOT_KINDS = [
  'EXCESS_SHOTS',
  'CROSS_FIRE',
  'DISPUTED_SHOT',
  ...FINAL_SERIES_IRREGULAR_SHOT_KINDS,
] as const;

export type IrregularShotKind = (typeof IRREGULAR_SHOT_KINDS)[number];
export type IrregularShotEvidenceRelation = (typeof IRREGULAR_SHOT_EVIDENCE_RELATIONS)[number];
export type IrregularShotResolutionCode = (typeof IRREGULAR_SHOT_RESOLUTION_CODES)[number];

interface IrregularShotCaseFields {
  readonly id: string;
  readonly eventId: string;
  readonly competitionId: string;
  readonly resultScope: ResultScope;
  readonly kind: IrregularShotKind;
  readonly subjectLaneId: string;
  readonly adjacentLaneIds: readonly string[];
  readonly windowStartAt: Date;
  readonly windowEndAt: Date;
  readonly summary: string;
  readonly ruleReference: string;
  readonly openedBy: string;
  readonly occurredAt: Date;
  readonly createdAt: Date;
}

export class IrregularShotCase extends frozenRecord<IrregularShotCaseFields>() {
  private constructor(fields: IrregularShotCaseFields) {
    Object.freeze(fields.adjacentLaneIds);
    super(fields);
  }

  static create(props: {
    id?: string;
    eventId: string;
    competitionId: string;
    resultScope: ResultScope;
    kind: IrregularShotKind;
    subjectLaneId: string;
    adjacentLaneIds: readonly string[];
    windowStartAt: Date;
    windowEndAt: Date;
    summary: string;
    ruleReference?: string;
    openedBy: string;
    occurredAt: Date;
    createdAt?: Date;
  }): IrregularShotCase {
    if (!IRREGULAR_SHOT_KINDS.includes(props.kind)) throw new Error('Irregular shot kind is invalid');
    if (
      FINAL_SERIES_IRREGULAR_SHOT_KINDS.includes(props.kind as (typeof FINAL_SERIES_IRREGULAR_SHOT_KINDS)[number]) &&
      props.resultScope !== 'FINAL'
    ) {
      throw new Error('A Final-series irregular shot kind requires FINAL result scope');
    }
    const subjectLaneId = requiredText(props.subjectLaneId, 'subjectLaneId');
    const adjacentLaneIds = [...new Set(props.adjacentLaneIds.map((value) => requiredText(value, 'adjacentLaneId')))];
    if (adjacentLaneIds.includes(subjectLaneId)) throw new Error('The subject Lane cannot also be an adjacent Lane');
    const windowStartAt = validDate(props.windowStartAt, 'windowStartAt');
    const windowEndAt = validDate(props.windowEndAt, 'windowEndAt');
    if (windowEndAt.getTime() < windowStartAt.getTime()) throw new Error('Evidence window end must not precede start');
    if (windowEndAt.getTime() - windowStartAt.getTime() > 30 * 60_000) {
      throw new Error('Evidence window must not exceed 30 minutes');
    }
    const defaultRule = defaultRuleReference(props.kind);
    return new IrregularShotCase({
      id: props.id ?? crypto.randomUUID(),
      eventId: requiredText(props.eventId, 'eventId'),
      competitionId: requiredText(props.competitionId, 'competitionId'),
      resultScope: props.resultScope,
      kind: props.kind,
      subjectLaneId,
      adjacentLaneIds,
      windowStartAt,
      windowEndAt,
      summary: requiredText(props.summary, 'summary'),
      ruleReference: requiredText(props.ruleReference ?? defaultRule, 'ruleReference'),
      openedBy: requiredText(props.openedBy, 'openedBy'),
      occurredAt: validDate(props.occurredAt, 'occurredAt'),
      createdAt: validDate(props.createdAt ?? new Date(), 'createdAt'),
    });
  }

  static reconstruct(props: Parameters<typeof IrregularShotCase.create>[0] & { id: string; createdAt: Date }) {
    return IrregularShotCase.create(props);
  }
}

function defaultRuleReference(kind: IrregularShotKind): string {
  switch (kind) {
    case 'EXCESS_SHOTS':
      return 'ISSF 6.11.5';
    case 'CROSS_FIRE':
    case 'DISPUTED_SHOT':
      return 'ISSF 6.11.6';
    case 'LATE_OR_UNFIRED_SHOT':
    case 'MULTIPLE_SHOTS_SAME_TARGET':
      return 'ISSF 6.17.4(m)';
    case 'READY_POSITION':
      return 'ISSF 6.17.4(n) / 6.17.5(j)';
  }
}

interface IrregularShotEvidenceFields {
  readonly id: string;
  readonly caseId: string;
  readonly relation: IrregularShotEvidenceRelation;
  readonly observationId: string;
  readonly shotId: string;
  readonly laneId: string;
  readonly sessionId: string;
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly shotNumberInSeries: number;
  readonly mode: 'SIGHTING' | 'MATCH';
  readonly effectiveScoreX10: number;
  readonly firedAt: Date;
  readonly receivedAt: Date;
  readonly statement: string;
  readonly officialName: string;
  readonly recordedAt: Date;
}

export class IrregularShotEvidence extends frozenRecord<IrregularShotEvidenceFields>() {
  private constructor(fields: IrregularShotEvidenceFields) {
    super(fields);
  }

  static fromObservation(props: {
    id?: string;
    caseId: string;
    relation: IrregularShotEvidenceRelation;
    observation: CompetitionShotObservation;
    statement?: string;
    officialName: string;
    recordedAt?: Date;
  }): IrregularShotEvidence {
    if (!IRREGULAR_SHOT_EVIDENCE_RELATIONS.includes(props.relation)) {
      throw new Error('Irregular shot evidence relation is invalid');
    }
    return new IrregularShotEvidence({
      id: props.id ?? crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      relation: props.relation,
      observationId: props.observation.id,
      shotId: props.observation.shotId,
      laneId: props.observation.laneId,
      sessionId: props.observation.sessionId,
      stageIndex: props.observation.stageIndex,
      seriesIndex: props.observation.seriesIndex,
      shotNumberInSeries: props.observation.shotNumberInSeries,
      mode: props.observation.mode,
      effectiveScoreX10: props.observation.effectiveScoreX10,
      firedAt: props.observation.firedAt,
      receivedAt: props.observation.receivedAt,
      statement: optionalText(props.statement) ?? 'Observation linked as case evidence',
      officialName: requiredText(props.officialName, 'officialName'),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
    });
  }

  static reconstruct(props: IrregularShotEvidenceFields): IrregularShotEvidence {
    return new IrregularShotEvidence({
      id: props.id,
      caseId: props.caseId,
      relation: props.relation,
      observationId: props.observationId,
      shotId: props.shotId,
      laneId: props.laneId,
      sessionId: props.sessionId,
      stageIndex: props.stageIndex,
      seriesIndex: props.seriesIndex,
      shotNumberInSeries: props.shotNumberInSeries,
      mode: props.mode,
      effectiveScoreX10: props.effectiveScoreX10,
      firedAt: validDate(props.firedAt, 'firedAt'),
      receivedAt: validDate(props.receivedAt, 'receivedAt'),
      statement: props.statement,
      officialName: props.officialName,
      recordedAt: validDate(props.recordedAt, 'recordedAt'),
    });
  }
}

interface IrregularShotCaseEntryFields {
  readonly id: string;
  readonly caseId: string;
  readonly type: CaseEntryType;
  readonly statement: string;
  readonly officialName: string;
  readonly ruleReference: string | null;
  readonly resolutionCode: IrregularShotResolutionCode | null;
  readonly incidentReportId: string | null;
  readonly scoringDecisionIds: readonly string[];
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

export class IrregularShotCaseEntry extends frozenRecord<IrregularShotCaseEntryFields>() {
  private constructor(fields: IrregularShotCaseEntryFields) {
    Object.freeze(fields.scoringDecisionIds);
    super(fields);
  }

  static create(props: {
    id?: string;
    caseId: string;
    type: CaseEntryType;
    statement: string;
    officialName: string;
    ruleReference?: string;
    resolutionCode?: IrregularShotResolutionCode;
    incidentReportId?: string;
    scoringDecisionIds?: readonly string[];
    occurredAt?: Date;
    recordedAt?: Date;
  }): IrregularShotCaseEntry {
    if (!CASE_ENTRY_TYPES.includes(props.type)) throw new Error('Irregular shot entry type is invalid');
    const resolution = props.type === 'RESOLVED';
    const incidentReportId = optionalText(props.incidentReportId);
    if (resolution !== Boolean(props.resolutionCode) || resolution !== Boolean(incidentReportId)) {
      throw new Error('A resolution requires a resolution code and Range Incident Report');
    }
    const decisionIds = [
      ...new Set((props.scoringDecisionIds ?? []).map((value) => requiredText(value, 'decisionId'))),
    ];
    if (!resolution && decisionIds.length > 0) throw new Error('Only a resolution may link scoring decisions');
    if (resolution && props.resolutionCode !== 'NO_SCORE_CHANGE' && decisionIds.length === 0) {
      throw new Error('A score-affecting resolution requires at least one scoring decision');
    }
    return new IrregularShotCaseEntry({
      id: props.id ?? crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      type: props.type,
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      ruleReference: optionalText(props.ruleReference),
      resolutionCode: props.resolutionCode ?? null,
      incidentReportId,
      scoringDecisionIds: decisionIds,
      occurredAt: validDate(props.occurredAt ?? new Date(), 'occurredAt'),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
    });
  }

  static reconstruct(props: Parameters<typeof IrregularShotCaseEntry.create>[0] & { id: string; recordedAt: Date }) {
    return IrregularShotCaseEntry.create(props);
  }
}
