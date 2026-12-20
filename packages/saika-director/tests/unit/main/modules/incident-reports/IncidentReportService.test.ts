import { describe, expect, it, vi } from 'vitest';

import type { IChampionshipRecordReader } from '@/main/modules/championship';
import { IncidentReportPublicationBlocker } from '@/main/modules/incident-reports';
import { IncidentReportService } from '@/main/modules/incident-reports/application/IncidentReportService';
import type { IRangeIncidentReportRepository } from '@/main/modules/incident-reports/domain/IRangeIncidentReportRepository';
import type { RangeIncidentReport } from '@/main/modules/incident-reports/domain/RangeIncidentReport';
import type { RangeIncidentReportEntry } from '@/main/modules/incident-reports/domain/RangeIncidentReportEntry';
import type { IScoringDecisionRepository } from '@/main/modules/scoring-decisions';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const RESULT_ID = '22222222-2222-4222-8222-222222222222';

function decision(incidentReportNumber?: string): ScoringDecision {
  return ScoringDecision.create({
    eventId: EVENT_ID,
    participantId: 'participant-1',
    relayNumber: 1,
    resultScope: 'QUALIFICATION',
    resultIdAtDecision: RESULT_ID,
    sourceCompetitionId: null,
    type: 'EXTRA_TIME',
    applicationPolicy: 'NONE',
    ruleReference: '6.11.3.2',
    incidentReportNumber,
    publicRemark: 'Five minutes extra time',
    officialName: 'Jury A',
  });
}

function harness(history: ScoringDecision[] = []) {
  const reports: RangeIncidentReport[] = [];
  const entries: RangeIncidentReportEntry[] = [];
  const repository: IRangeIncidentReportRepository = {
    appendReport: vi.fn((report) => reports.push(report)),
    findReportById: vi.fn((id) => reports.find((report) => report.id === id) ?? null),
    findReportBySerial: vi.fn(
      (eventId, serial) =>
        reports.find(
          (report) => report.eventId === eventId && report.serialNumber.toUpperCase() === serial.trim().toUpperCase(),
        ) ?? null,
    ),
    findReportsByEvent: vi.fn((eventId) => reports.filter((report) => report.eventId === eventId)),
    appendEntry: vi.fn((entry) => entries.push(entry)),
    findEntriesByReportIds: vi.fn((ids) => {
      const result = new Map<string, RangeIncidentReportEntry[]>();
      for (const id of ids)
        result.set(
          id,
          entries.filter((entry) => entry.reportId === id),
        );
      return result;
    }),
  };
  const decisions: IScoringDecisionRepository = {
    append: vi.fn((item) => history.push(item)),
    findById: vi.fn((id) => history.find((item) => item.id === id) ?? null),
    findByTarget: vi.fn(() => [...history]),
    findByEventId: vi.fn((eventId, scope) =>
      history.filter((item) => item.eventId === eventId && item.resultScope === scope),
    ),
  };
  const events: Pick<IChampionshipRecordReader, 'event'> = {
    event: vi.fn((eventId) =>
      eventId === EVENT_ID
        ? {
            id: EVENT_ID,
            name: '10m Air Rifle',
            eventType: 'BR60S',
            round: 'Qualification',
            sortOrder: 0,
            rulePackId: null,
            rulePackFingerprint: null,
          }
        : undefined,
    ),
  };
  return {
    service: new IncidentReportService(events, repository, decisions),
    blocker: new IncidentReportPublicationBlocker(repository, decisions),
    reports,
    entries,
  };
}

function createReport(service: IncidentReportService, serialNumber = 'IR-42') {
  return service.create({
    eventId: EVENT_ID,
    serialNumber,
    occurredAt: '2026-08-29T01:02:03.000Z',
    relayNumber: 1,
    firingPointNumber: 12,
    athleteName: 'Alex Athlete',
    details: 'Target stopped responding.',
    ruleReferences: '6.14.6',
    penalty: 'Extra time granted',
    initiatorRole: 'RANGE_OFFICER',
    initiatorName: 'Range Officer A',
  });
}

describe('IncidentReportService', () => {
  it('links substantive decisions by serial and projects signatures and forwarding independently', async () => {
    const { service, blocker } = harness([decision('ir-42')]);
    const created = await createReport(service);

    expect(created.linkedDecisions).toHaveLength(1);
    expect(blocker.getIssues(EVENT_ID, 'QUALIFICATION')).toEqual([]);
    expect(created.missingSignatureRoles).not.toContain('RANGE_OFFICER');
    expect(created.forwarded).toBe(false);

    await service.appendEntry({
      reportId: created.id,
      type: 'SIGNATURE',
      officialRole: 'COMPETITION_JURY_MEMBER',
      officialName: 'Jury B',
    });
    await service.appendEntry({
      reportId: created.id,
      type: 'FORWARDED',
      destination: 'RTS Office',
      officialName: 'Range Officer A',
    });

    const status = await service.listByEvent(EVENT_ID);
    expect(status).toMatchObject({ requiredDecisionCount: 1, coveredDecisionCount: 1, uncoveredDecisions: [] });
    expect(status.reports[0]).toMatchObject({ forwarded: true, voided: false });
    expect(status.reports[0]?.missingSignatureRoles).not.toContain('COMPETITION_JURY_MEMBER');
  });

  it('distinguishes missing, unknown, and voided report references in the decision coverage audit', async () => {
    const history = [decision(), decision('IR-NOT-REGISTERED'), decision('IR-VOID')];
    const { service, blocker } = harness(history);
    const report = await createReport(service, 'IR-VOID');
    await service.appendEntry({
      reportId: report.id,
      type: 'VOID',
      statement: 'Created for the wrong event',
      officialName: 'Jury Chair',
    });

    const status = await service.listByEvent(EVENT_ID);

    expect(blocker.getIssues(EVENT_ID, 'QUALIFICATION')).toHaveLength(3);
    expect(blocker.getIssues(EVENT_ID, 'FINAL')).toEqual([]);
    expect(status).toMatchObject({ requiredDecisionCount: 3, coveredDecisionCount: 0 });
    expect(status.uncoveredDecisions.map((item) => item.coverageIssue)).toEqual([
      'MISSING_REFERENCE',
      'REPORT_NOT_FOUND',
      'REPORT_VOIDED',
    ]);
  });

  it('clears a report hold only when its scoring decision is revoked', () => {
    const original = decision();
    const history = [original];
    const { blocker } = harness(history);
    expect(blocker.getIssues(EVENT_ID, 'QUALIFICATION')).toHaveLength(1);
    history.push(
      ScoringDecision.createRevocation({
        eventId: EVENT_ID,
        participantId: original.participantId,
        relayNumber: 1,
        resultScope: 'QUALIFICATION',
        resultIdAtDecision: RESULT_ID,
        sourceCompetitionId: null,
        reversesDecisionId: original.id,
        ruleReference: 'Jury review',
        reason: 'Decision withdrawn',
        officialName: 'Jury',
      }),
    );
    expect(blocker.getIssues(EVENT_ID, 'QUALIFICATION')).toEqual([]);
  });

  it('keeps voiding append-only and rejects later entries or duplicate serials', () => {
    const { service, reports, entries } = harness();
    const report = createReport(service);
    service.appendEntry({
      reportId: report.id,
      type: 'VOID',
      statement: 'Duplicate paper form',
      officialName: 'Jury Chair',
    });

    expect(() =>
      service.appendEntry({
        reportId: report.id,
        type: 'NOTE',
        statement: 'Late note',
        officialName: 'Jury Chair',
      }),
    ).toThrow('voided');
    expect(() => createReport(service, 'ir-42')).toThrow('already exists');
    expect(reports).toHaveLength(1);
    expect(entries).toHaveLength(1);
  });
});
