import type { ResultScope } from '@/shared/ipc/contracts';
import type { IRangeIncidentReportRepository } from '@/main/modules/incident-reports';
import type { IScoringDecisionRepository } from '@/main/modules/scoring-decisions';
import type { IResultPublicationBlocker } from '@/main/modules/result-publication';
import { caseStatus } from '@/shared/caseLifecycle';

import type { IrregularShotCase, IrregularShotCaseEntry } from '../domain/IrregularShotCase';
import type { IIrregularShotCaseRepository } from '../domain/IIrregularShotCaseRepository';
import { activeScoringDecisionIds, irregularShotResolutionIssues } from './irregularShotResolution';

export class IrregularShotPublicationBlocker implements IResultPublicationBlocker {
  constructor(
    private readonly repository: IIrregularShotCaseRepository,
    private readonly incidentReports: IRangeIncidentReportRepository,
    private readonly decisions: IScoringDecisionRepository,
  ) {}

  getIssues(eventId: string, resultScope: ResultScope): readonly string[] {
    return [...this.getCaseIssues(eventId, resultScope).values()].flat();
  }

  /** Case-addressable projection used by operational UI without weakening the generic blocker port. */
  getCaseIssues(eventId: string, resultScope: ResultScope): ReadonlyMap<string, readonly string[]> {
    const values = this.repository.findCasesByEvent(eventId, resultScope);
    const entries = this.repository.findEntries(values.map((value) => value.id));
    return this.evaluateCases(eventId, resultScope, values, entries);
  }

  evaluateCases(
    eventId: string,
    resultScope: ResultScope,
    values: readonly IrregularShotCase[],
    entries: ReadonlyMap<string, readonly IrregularShotCaseEntry[]>,
  ): ReadonlyMap<string, readonly string[]> {
    const activeDecisionIds = activeScoringDecisionIds(this.decisions, eventId, resultScope);
    const issues = new Map<string, string[]>();
    for (const value of values) {
      const caseIssues: string[] = [];
      const history = entries.get(value.id) ?? [];
      const status = caseStatus(history);
      if (status === 'OPEN' || status === 'REFERRED') {
        caseIssues.push(`Irregular shot case ${value.id} is unresolved`);
        issues.set(value.id, caseIssues);
        continue;
      }
      if (status !== 'RESOLVED' && status !== 'CLOSED') continue;
      const resolution = [...history].reverse().find((entry) => entry.type === 'RESOLVED');
      if (!resolution?.incidentReportId) {
        caseIssues.push(`Irregular shot case ${value.id} has no current Range Incident Report`);
        issues.set(value.id, caseIssues);
        continue;
      }
      for (const issue of irregularShotResolutionIssues(
        { incidentReportId: resolution.incidentReportId, scoringDecisionIds: resolution.scoringDecisionIds },
        eventId,
        activeDecisionIds,
        this.incidentReports,
      )) {
        caseIssues.push(
          issue === 'DECISION_REVOKED'
            ? `Irregular shot case ${value.id} references a revoked scoring decision`
            : `Irregular shot case ${value.id} references an unavailable Range Incident Report`,
        );
      }
      if (caseIssues.length > 0) issues.set(value.id, caseIssues);
    }
    return issues;
  }
}
