import type { UncoveredIncidentDecisionDto } from '@/shared/ipc/contracts/incidentReports.contract';
import {
  SCORING_DECISION_TYPES,
  requiresIncidentReport,
  type ScoringDecisionType,
} from '@/shared/scoringDecisionTargets';
import type { ScoringDecision } from '@/main/modules/scoring-decisions';

import type { IRangeIncidentReportRepository } from './IRangeIncidentReportRepository';
import type { RangeIncidentReport } from './RangeIncidentReport';
import { isRangeIncidentReportVoided, type RangeIncidentReportEntry } from './RangeIncidentReportEntry';

export const REPORT_REQUIRED_DECISION_TYPES: ReadonlySet<ScoringDecisionType> = new Set(
  SCORING_DECISION_TYPES.filter(requiresIncidentReport),
);
export type IncidentReportCoverageIssue = UncoveredIncidentDecisionDto['coverageIssue'];
export function normalizeIncidentReportSerial(value: string): string {
  return value.trim().toUpperCase();
}

/** Shared by the IR ledger and publication review; callers supply only current scoring decisions. */
export function inspectIncidentReportCoverage(
  activeDecisions: readonly ScoringDecision[],
  reports: readonly RangeIncidentReport[],
  entriesByReport: ReadonlyMap<string, readonly RangeIncidentReportEntry[]>,
  requiredTypes: ReadonlySet<ScoringDecisionType> = REPORT_REQUIRED_DECISION_TYPES,
) {
  const requiredDecisions = activeDecisions.filter((decision) => requiredTypes.has(decision.type));
  const reportsBySerial = new Map(
    reports.map((report) => [normalizeIncidentReportSerial(report.serialNumber), report]),
  );
  const uncovered: { decision: ScoringDecision; coverageIssue: IncidentReportCoverageIssue }[] = [];
  for (const decision of requiredDecisions) {
    const reference = decision.incidentReportNumber;
    const report = reference ? reportsBySerial.get(normalizeIncidentReportSerial(reference)) : undefined;
    if (!reference) uncovered.push({ decision, coverageIssue: 'MISSING_REFERENCE' });
    else if (!report) uncovered.push({ decision, coverageIssue: 'REPORT_NOT_FOUND' });
    else if (isRangeIncidentReportVoided(entriesByReport.get(report.id) ?? []))
      uncovered.push({ decision, coverageIssue: 'REPORT_VOIDED' });
  }
  return { requiredDecisions, uncovered };
}

/** Why a report cannot stand as the current Range Incident Report of a record of the event, or null when it can. */
export function currentRangeIncidentReportIssue(
  reports: Pick<IRangeIncidentReportRepository, 'findReportById' | 'findEntriesByReportIds'>,
  reportId: string,
  eventId: string,
): 'NOT_IN_EVENT' | 'VOIDED' | null {
  const report = reports.findReportById(reportId);
  if (!report || report.eventId !== eventId) return 'NOT_IN_EVENT';
  return isRangeIncidentReportVoided(reports.findEntriesByReportIds([report.id]).get(report.id) ?? [])
    ? 'VOIDED'
    : null;
}
