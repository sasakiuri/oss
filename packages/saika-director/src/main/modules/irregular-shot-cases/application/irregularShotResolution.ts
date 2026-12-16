import { currentRangeIncidentReportIssue, type IRangeIncidentReportRepository } from '@/main/modules/incident-reports';
import { getActiveScoringDecisions, type IScoringDecisionRepository } from '@/main/modules/scoring-decisions';
import type { ResultScope } from '@/shared/ipc/contracts';

/** What keeps a resolution from standing: its Range Incident Report, then a linked decision no longer active. */
export type IrregularShotResolutionIssue = 'REPORT_NOT_IN_EVENT' | 'REPORT_VOIDED' | 'DECISION_REVOKED';

/** The ids of the event scope's scoring decisions that no revocation reversed. */
export function activeScoringDecisionIds(
  decisions: IScoringDecisionRepository,
  eventId: string,
  resultScope: ResultScope,
): ReadonlySet<string> {
  return new Set(getActiveScoringDecisions(decisions.findByEventId(eventId, resultScope)).map((value) => value.id));
}

/** Why a resolution of a case in the event does not stand, report issue first; empty when it stands. */
export function irregularShotResolutionIssues(
  resolution: { readonly incidentReportId: string; readonly scoringDecisionIds: readonly string[] },
  eventId: string,
  activeDecisionIds: ReadonlySet<string>,
  reports: Pick<IRangeIncidentReportRepository, 'findReportById' | 'findEntriesByReportIds'>,
): IrregularShotResolutionIssue[] {
  const issues: IrregularShotResolutionIssue[] = [];
  const reportIssue = currentRangeIncidentReportIssue(reports, resolution.incidentReportId, eventId);
  if (reportIssue) issues.push(reportIssue === 'VOIDED' ? 'REPORT_VOIDED' : 'REPORT_NOT_IN_EVENT');
  if (resolution.scoringDecisionIds.some((id) => !activeDecisionIds.has(id))) issues.push('DECISION_REVOKED');
  return issues;
}
