import { useMemo } from 'react';
import { FileWarning, Plus, RefreshCw, TriangleAlert } from 'lucide-react';

import type { ParticipantDto, RangeIncidentReportDto } from '@/shared/ipc/contracts';
import { CaseWorkspaceLayout } from '../shared/cases/CaseWorkspaceLayout';
import { Button } from '../shared/common/Button';
import { SummaryCard } from '../shared/common/SummaryCard';
import { IncidentReportCreateForm } from './IncidentReportCreateForm';
import { IncidentReportDetail } from './IncidentReportDetail';
import { useIncidentReportWorkspace } from './useIncidentReportWorkspace';

interface IncidentReportsViewProps {
  eventId: string;
  eventName?: string;
  participants: readonly ParticipantDto[];
}

export function IncidentReportsView({ eventId, eventName, participants }: IncidentReportsViewProps) {
  const {
    status,
    selectedReportId,
    setSelectedReportId,
    selectedReport,
    showCreate,
    setShowCreate,
    loading,
    saving,
    error,
    loadStatus,
    createReport,
    appendEntry,
    openPrint,
  } = useIncidentReportWorkspace(eventId);
  const participantNames = useMemo(
    () => new Map(participants.map((participant) => [participant.id, participant.playerName])),
    [participants],
  );

  const activeReports = status?.reports.filter((report) => !report.voided) ?? [];
  const awaitingForwarding = activeReports.filter((report) => !report.forwarded).length;

  return (
    <CaseWorkspaceLayout
      header={
        <header className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <FileWarning size={17} aria-hidden="true" />
              <h2 className="text-sm font-semibold text-vscode-text">Range Incident Reports</h2>
            </div>
            <p className="mt-1 text-xs text-vscode-text-muted">
              ISSF 6.14.6 append-only Form IR ledger{eventName ? ` for ${eventName}` : ''}.
            </p>
          </div>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={loading} onClick={() => void loadStatus()}>
              <RefreshCw size={13} aria-hidden="true" /> Refresh
            </Button>
            <Button size="sm" onClick={() => setShowCreate(true)}>
              <Plus size={14} aria-hidden="true" /> New incident report
            </Button>
          </div>
        </header>
      }
      summary={
        <section className="grid gap-3 sm:grid-cols-3">
          <SummaryCard label="Active reports" value={activeReports.length.toString()} />
          <SummaryCard
            label="Scoring-decision coverage"
            value={`${status?.coveredDecisionCount ?? 0} / ${status?.requiredDecisionCount ?? 0}`}
          />
          <SummaryCard label="Forwarding not recorded" value={awaitingForwarding.toString()} />
        </section>
      }
      error={error}
      loading={loading}
      loadingText="Loading incident reports…"
      empty={
        status &&
        status.reports.length === 0 &&
        !showCreate && (
          <div className="border-y border-vscode-border py-5">
            <p className="text-[13px] font-medium text-vscode-text">No Range Incident Reports</p>
            <p className="mt-1 text-xs text-vscode-text-muted">
              Initiate a report for irregularities, penalties, malfunctions, extra time, repeats, misses, or annulments.
            </p>
          </div>
        )
      }
      cases={status?.reports ?? []}
      listLabel="Reports"
      listHeightClass="max-h-[42rem]"
      selectedCaseId={selectedReportId}
      onSelect={setSelectedReportId}
      renderItem={(report) => <ReportListText report={report} />}
      detail={
        selectedReport ? (
          <IncidentReportDetail
            key={selectedReport.id}
            report={selectedReport}
            saving={saving}
            onAppendEntry={appendEntry}
            onPrint={openPrint}
          />
        ) : null
      }
      placeholder="Select a report."
    >
      {showCreate && (
        <IncidentReportCreateForm
          eventId={eventId}
          participants={participants}
          saving={saving}
          onSubmit={createReport}
          onCancel={() => setShowCreate(false)}
        />
      )}

      {status && status.uncoveredDecisions.length > 0 && (
        <section className="rounded-[3px] border border-vscode-warning/50 bg-vscode-warning/5 p-3">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-vscode-text">
            <TriangleAlert size={14} aria-hidden="true" /> Decisions needing an active registered IR
          </div>
          <div className="mt-2 space-y-2">
            {status.uncoveredDecisions.map((decision) => (
              <div key={decision.id} className="text-xs text-vscode-text">
                <span className="font-medium">
                  {decision.type.replaceAll('_', ' ')} ·{' '}
                  {participantNames.get(decision.participantId) ?? decision.participantId} · Relay{' '}
                  {decision.relayNumber}
                </span>
                <span className="ml-2 text-vscode-warning">{formatCoverageIssue(decision.coverageIssue)}</span>
                <span className="block text-vscode-text-muted">
                  {decision.publicRemark} · Rule {decision.ruleReference}
                  {decision.incidentReportNumber ? ` · IR ${decision.incidentReportNumber}` : ''}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}
    </CaseWorkspaceLayout>
  );
}

function ReportListText({ report }: { report: RangeIncidentReportDto }) {
  return (
    <>
      <span className="flex items-center justify-between gap-2 text-[13px] font-medium text-vscode-text">
        IR {report.serialNumber}
        <span
          className={
            report.voided ? 'text-vscode-error' : report.forwarded ? 'text-vscode-success' : 'text-vscode-warning'
          }
        >
          {report.voided ? 'Void' : report.forwarded ? 'Sent' : 'Open'}
        </span>
      </span>
      <span className="mt-0.5 block truncate text-xs text-vscode-text-muted">
        {report.athleteName ?? 'General range incident'}
      </span>
      <span className="block text-xs text-vscode-text-muted">{new Date(report.occurredAt).toLocaleString()}</span>
    </>
  );
}

function formatCoverageIssue(issue: string): string {
  switch (issue) {
    case 'MISSING_REFERENCE':
      return 'IR number missing';
    case 'REPORT_NOT_FOUND':
      return 'Referenced IR is not registered';
    case 'REPORT_VOIDED':
      return 'Referenced IR is voided';
    default:
      return issue;
  }
}
