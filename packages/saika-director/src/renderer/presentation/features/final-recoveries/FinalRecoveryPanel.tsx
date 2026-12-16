import { RefreshCw, ShieldAlert } from 'lucide-react';

import { sentenceCaseLabel } from '@/renderer/presentation/formatters/enumLabel';
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';
import type { CompetitionPhase } from '@sasakiuri/saika-protocol/CompetitionState';

import { CaseList } from '../shared/cases/CaseList';
import { CaseWorkspaceHeader } from '../shared/cases/CaseWorkspaceHeader';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';

import { CreateRecoveryForm } from './CreateRecoveryForm';
import { RecoveryDetail } from './RecoveryDetail';
import { useFinalRecoveryCases } from './useFinalRecoveryCases';

interface FinalRecoveryPanelProps {
  competitionId: string;
  competitionTypeId?: string;
  phase: CompetitionPhase;
  lanes: readonly DirectorLaneSnapshotDto[];
  eventId?: string;
  disabled?: boolean;
}

export function FinalRecoveryPanel({
  competitionId,
  competitionTypeId,
  phase,
  lanes,
  eventId,
  disabled = false,
}: FinalRecoveryPanelProps) {
  const { cases, run, selectedCaseId, selectCase, selectedCase, loading, saving, error, loadCases, commands } =
    useFinalRecoveryCases(competitionId);

  return (
    <div className="space-y-4">
      <CaseWorkspaceHeader
        icon={ShieldAlert}
        title="Final recovery cases"
        description="Record Jury rulings and resumption conditions here. Use the separate controls for STOP, target examinations, scoring decisions, and incident reports."
        actions={
          <Button size="sm" variant="secondary" disabled={loading || saving} onClick={() => void loadCases()}>
            <RefreshCw size={13} aria-hidden="true" /> Refresh
          </Button>
        }
      />

      {error && <InlineError>{error}</InlineError>}

      <CreateRecoveryForm
        competitionId={competitionId}
        competitionTypeId={competitionTypeId}
        eventId={eventId}
        phase={phase}
        lanes={lanes}
        run={run}
        disabled={disabled || saving}
        onCreate={commands.create}
      />

      <CaseList
        columnsClass="lg:grid-cols-[17rem_minmax(0,1fr)]"
        cases={cases}
        loading={loading}
        emptyText="No recovery cases."
        selectedCaseId={selectedCaseId}
        onSelect={selectCase}
        renderItem={(value) => (
          <>
            <span className="block text-[13px] font-medium text-vscode-text">
              {sentenceCaseLabel(value.incidentType)} · {sentenceCaseLabel(value.phase)}
            </span>
            <span className="mt-0.5 block truncate text-xs text-vscode-text-muted">
              {value.status} · {value.summary}
            </span>
          </>
        )}
        detail={
          selectedCase && (
            <RecoveryDetail
              key={selectedCase.id}
              value={selectedCase}
              lanes={lanes}
              disabled={disabled || saving}
              onBindAllowanceSubject={commands.bindAllowanceSubject}
              onAppend={commands.appendEntry}
            />
          )
        }
      />
    </div>
  );
}
