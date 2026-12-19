import { GetEventByIdToken, type GetEventByIdResponse } from '@/main/modules/championship';
import type { IRangeIncidentReportRepository } from '@/main/modules/incident-reports';
import {
  originalReceiptFingerprint,
  type CompetitionShotObservation,
  type ICompetitionShotJournal,
} from '@/main/modules/mqtt';
import type { IScoringDecisionRepository } from '@/main/modules/scoring-decisions';
import type { QueryBus } from '@/main/shared-infra/cqrs/QueryBus';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type {
  AddIrregularShotEvidencePayload,
  AppendIrregularShotCaseEntryPayload,
  CreateIrregularShotCasePayload,
  IrregularShotCaseDto,
  ListIrregularShotCasesPayload,
} from '@/shared/ipc/contracts';

import type { IIrregularShotCaseRepository } from '../domain/IIrregularShotCaseRepository';
import { IrregularShotPublicationBlocker } from './IrregularShotPublicationBlocker';
import { activeScoringDecisionIds, irregularShotResolutionIssues } from './irregularShotResolution';
import {
  IrregularShotCase,
  IrregularShotCaseEntry,
  IrregularShotEvidence,
  FINAL_SERIES_IRREGULAR_SHOT_KINDS,
} from '../domain/IrregularShotCase';
import { assertCaseTransition } from '@/main/domain/caseLifecycle';
import { caseEvidenceAddable, caseStatus } from '@/shared/caseLifecycle';

export class IrregularShotCaseService {
  private readonly publicationBlocker: IrregularShotPublicationBlocker;

  constructor(
    private readonly queryBus: QueryBus,
    private readonly repository: IIrregularShotCaseRepository,
    private readonly shots: ICompetitionShotJournal,
    private readonly incidentReports: IRangeIncidentReportRepository,
    private readonly decisions: IScoringDecisionRepository,
    private readonly competitionTypes: CompetitionTypeRegistry,
  ) {
    this.publicationBlocker = new IrregularShotPublicationBlocker(repository, incidentReports, decisions);
  }

  async list(input: ListIrregularShotCasesPayload): Promise<IrregularShotCaseDto[]> {
    await this.requireEvent(input.eventId);
    return this.project(this.repository.findCasesByEvent(input.eventId, input.resultScope), 'LIST');
  }

  async create(input: CreateIrregularShotCasePayload): Promise<IrregularShotCaseDto> {
    const event = await this.requireEvent(input.eventId);
    const finalSeriesPolicy = this.resolveFinalSeriesPolicy(input, event.eventType);
    const value = IrregularShotCase.create({
      ...input,
      ...(input.ruleReference
        ? { ruleReference: input.ruleReference }
        : finalSeriesPolicy
          ? { ruleReference: finalSeriesPolicy.ruleReference }
          : {}),
      windowStartAt: new Date(input.windowStartAt),
      windowEndAt: new Date(input.windowEndAt),
      occurredAt: new Date(input.occurredAt),
    });
    this.repository.appendCase(value);
    return this.project([value], 'UPDATED')[0]!;
  }

  private resolveFinalSeriesPolicy(input: CreateIrregularShotCasePayload, eventType: string) {
    if (!FINAL_SERIES_IRREGULAR_SHOT_KINDS.includes(input.kind as (typeof FINAL_SERIES_IRREGULAR_SHOT_KINDS)[number])) {
      return null;
    }
    if (input.resultScope !== 'FINAL') throw new Error('A Final-series incident requires FINAL result scope');
    const policy = this.competitionTypes
      .get(eventType)
      .finalSeriesAdjudication?.incidents.find((candidate) => candidate.kind === input.kind);
    if (!policy) throw new Error(`${input.kind} is not available for competition type ${eventType}`);
    return policy;
  }

  async addEvidence(input: AddIrregularShotEvidencePayload): Promise<IrregularShotCaseDto> {
    const value = this.requireEditable(input.caseId);
    const timeline = this.timeline(value);
    const observation = timeline.find((candidate) => candidate.id === input.observationId);
    if (!observation) throw new Error('The selected shot observation is outside this case evidence window');
    const existing = this.repository.findEvidence([value.id]).get(value.id) ?? [];
    const linked = new Set(
      existing.filter((item) => item.relation === input.relation).map((item) => item.observationId),
    );
    if (timeline.some((item) => linked.has(item.id) && sameFiledObservation(item, observation))) {
      throw new Error('This observation and relation are already linked');
    }
    this.repository.appendEvidence(
      IrregularShotEvidence.fromObservation({
        caseId: value.id,
        relation: input.relation,
        observation,
        ...(input.statement ? { statement: input.statement } : {}),
        officialName: input.officialName,
      }),
    );
    return this.project([value], 'UPDATED')[0]!;
  }

  async appendEntry(input: AppendIrregularShotCaseEntryPayload): Promise<IrregularShotCaseDto> {
    const value = this.requireCase(input.caseId);
    const entries = this.repository.findEntries([value.id]).get(value.id) ?? [];
    const status = caseStatus(entries);
    assertCaseTransition(status, input.type, 'irregular shot case');
    if (input.type === 'RESOLVED') this.assertResolutionArtifacts(value, input);
    const { occurredAt, ...entryInput } = input;
    this.repository.appendEntry(
      IrregularShotCaseEntry.create({
        ...entryInput,
        ...(occurredAt ? { occurredAt: new Date(occurredAt) } : {}),
      }),
    );
    return this.project([value], 'UPDATED')[0]!;
  }

  private async requireEvent(eventId: string): Promise<GetEventByIdResponse> {
    const event = await this.queryBus.execute(GetEventByIdToken, { eventId });
    if (!event) throw new Error(`Event ${eventId} not found`);
    return event;
  }

  private requireCase(id: string): IrregularShotCase {
    const value = this.repository.findCaseById(id);
    if (!value) throw new Error(`Irregular shot case ${id} not found`);
    return value;
  }

  private requireEditable(id: string): IrregularShotCase {
    const value = this.requireCase(id);
    const status = caseStatus(this.repository.findEntries([id]).get(id) ?? []);
    if (!caseEvidenceAddable(status)) {
      throw new Error(`A ${status.toLowerCase()} irregular shot case cannot add evidence`);
    }
    return value;
  }

  private assertResolutionArtifacts(value: IrregularShotCase, input: AppendIrregularShotCaseEntryPayload): void {
    if (!input.incidentReportId || !input.resolutionCode) {
      throw new Error('A resolution requires a resolution code and Range Incident Report');
    }
    const decisionIds = [...new Set(input.scoringDecisionIds ?? [])];
    const issues = irregularShotResolutionIssues(
      { incidentReportId: input.incidentReportId, scoringDecisionIds: decisionIds },
      value.eventId,
      activeScoringDecisionIds(this.decisions, value.eventId, value.resultScope),
      this.incidentReports,
    );
    if (issues.includes('REPORT_NOT_IN_EVENT')) {
      throw new Error('The linked Range Incident Report must belong to this event');
    }
    if (issues.includes('REPORT_VOIDED')) throw new Error('A voided Range Incident Report cannot resolve a case');
    for (const id of decisionIds) {
      const decision = this.decisions.findById(id);
      if (!decision || decision.eventId !== value.eventId || decision.resultScope !== value.resultScope) {
        throw new Error(`Scoring decision ${id} must belong to this event and result scope`);
      }
      if (decision.sourceCompetitionId && decision.sourceCompetitionId !== value.competitionId) {
        throw new Error(`Scoring decision ${id} belongs to another competition`);
      }
    }
    if (issues.includes('DECISION_REVOKED')) throw new Error('A revoked scoring decision cannot resolve a case');
  }

  private timeline(
    value: IrregularShotCase,
    observations: readonly CompetitionShotObservation[] = this.shots.findByCompetition(value.competitionId),
  ) {
    const laneIds = new Set([value.subjectLaneId, ...value.adjacentLaneIds]);
    return observations
      .filter(
        (observation) =>
          laneIds.has(observation.laneId) &&
          observation.firedAt.getTime() >= value.windowStartAt.getTime() &&
          observation.firedAt.getTime() <= value.windowEndAt.getTime(),
      )
      .sort(
        (left, right) =>
          left.firedAt.getTime() - right.firedAt.getTime() || left.observedAt.getTime() - right.observedAt.getTime(),
      );
  }

  private project(values: readonly IrregularShotCase[], projection: 'LIST' | 'UPDATED'): IrregularShotCaseDto[] {
    const ids = values.map((value) => value.id);
    const entries = this.repository.findEntries(ids);
    const evidence = this.repository.findEvidence(ids);
    const blockedIds = new Set<string>();
    const scopes = new Map(values.map((value) => [value.resultScope, value.eventId]));
    for (const [resultScope, eventId] of scopes) {
      // An update only carries the changed case. Publication still checks the whole scope.
      const issues =
        projection === 'LIST'
          ? this.publicationBlocker.evaluateCases(
              eventId,
              resultScope,
              values.filter((value) => value.resultScope === resultScope),
              entries,
            )
          : this.publicationBlocker.getCaseIssues(eventId, resultScope);
      for (const id of issues.keys()) blockedIds.add(id);
    }
    const byCompetition = new Map<string, readonly CompetitionShotObservation[]>();
    return values.map((value) => {
      const observations = byCompetition.get(value.competitionId) ?? this.shots.findByCompetition(value.competitionId);
      byCompetition.set(value.competitionId, observations);
      const caseEntries = entries.get(value.id) ?? [];
      const status = caseStatus(caseEntries);
      return {
        id: value.id,
        eventId: value.eventId,
        competitionId: value.competitionId,
        resultScope: value.resultScope,
        kind: value.kind,
        subjectLaneId: value.subjectLaneId,
        adjacentLaneIds: [...value.adjacentLaneIds],
        windowStartAt: value.windowStartAt.toISOString(),
        windowEndAt: value.windowEndAt.toISOString(),
        summary: value.summary,
        ruleReference: value.ruleReference,
        openedBy: value.openedBy,
        occurredAt: value.occurredAt.toISOString(),
        createdAt: value.createdAt.toISOString(),
        status,
        publicationBlocked: blockedIds.has(value.id),
        timeline: this.timeline(value, observations).map((observation) => ({
          observationId: observation.id,
          shotId: observation.shotId,
          laneId: observation.laneId,
          sessionId: observation.sessionId,
          stageIndex: observation.stageIndex,
          seriesIndex: observation.seriesIndex,
          shotNumberInSeries: observation.shotNumberInSeries,
          mode: observation.mode,
          effectiveScoreX10: observation.effectiveScoreX10,
          firedAt: observation.firedAt.toISOString(),
          receivedAt: observation.receivedAt.toISOString(),
          scored: observation.scored,
          isRecorded: observation.isRecorded,
          isReplay: observation.isReplay,
        })),
        evidence: (evidence.get(value.id) ?? []).map((item) => ({
          id: item.id,
          caseId: item.caseId,
          relation: item.relation,
          observationId: item.observationId,
          shotId: item.shotId,
          laneId: item.laneId,
          sessionId: item.sessionId,
          stageIndex: item.stageIndex,
          seriesIndex: item.seriesIndex,
          shotNumberInSeries: item.shotNumberInSeries,
          mode: item.mode,
          effectiveScoreX10: item.effectiveScoreX10,
          firedAt: item.firedAt.toISOString(),
          receivedAt: item.receivedAt.toISOString(),
          statement: item.statement,
          officialName: item.officialName,
          recordedAt: item.recordedAt.toISOString(),
        })),
        entries: caseEntries.map((entry) => ({
          id: entry.id,
          caseId: entry.caseId,
          type: entry.type,
          statement: entry.statement,
          officialName: entry.officialName,
          ruleReference: entry.ruleReference,
          resolutionCode: entry.resolutionCode,
          incidentReportId: entry.incidentReportId,
          scoringDecisionIds: [...entry.scoringDecisionIds],
          occurredAt: entry.occurredAt.toISOString(),
          recordedAt: entry.recordedAt.toISOString(),
        })),
      };
    });
  }
}

function sameFiledObservation(left: CompetitionShotObservation, right: CompetitionShotObservation): boolean {
  if (left.id === right.id) return true;
  if (
    left.laneId !== right.laneId ||
    left.sessionId !== right.sessionId ||
    left.shotId !== right.shotId ||
    left.sourceObservationId !== right.sourceObservationId
  )
    return false;
  if (left.payloadJson === right.payloadJson) return true;
  try {
    // A Lane replay carries the same original as the receipt it repeats.
    return originalReceiptFingerprint(left.payloadJson) === originalReceiptFingerprint(right.payloadJson);
  } catch {
    // Older archives can retain unparseable originals. Only identical bytes establish a redelivery there.
    return false;
  }
}
