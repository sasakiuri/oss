import { RefreshCw, Wrench } from 'lucide-react';

import { sentenceCaseLabel } from '@/renderer/presentation/formatters/enumLabel';
import type { DirectorLaneSnapshotDto } from '@/shared/ipc/contracts';

import { CaseList } from '../shared/cases/CaseList';
import { CaseWorkspaceHeader } from '../shared/cases/CaseWorkspaceHeader';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';

import { CreateMalfunctionForm } from './CreateMalfunctionForm';
import { MalfunctionDetail } from './MalfunctionDetail';
import { useQualificationMalfunctionCases } from './useQualificationMalfunctionCases';

interface QualificationMalfunctionPanelProps {
  readonly competitionId: string;
  readonly eventId: string;
  readonly relayNumber: number;
  readonly lanes: readonly DirectorLaneSnapshotDto[];
  readonly supportsExceptionalMatchParts: boolean;
  readonly disabled?: boolean;
}

export function QualificationMalfunctionPanel({
  competitionId,
  eventId,
  relayNumber,
  lanes,
  supportsExceptionalMatchParts,
  disabled = false,
}: QualificationMalfunctionPanelProps) {
  const {
    cases,
    selectedCaseId,
    selectCase,
    selectedCase,
    linkedSignalIds,
    loading,
    saving,
    error,
    loadCases,
    commands,
  } = useQualificationMalfunctionCases(competitionId);

  return (
    <div className="space-y-4">
      <CaseWorkspaceHeader
        icon={Wrench}
        title="Qualification malfunction cases"
        description="Record each step: claim, inspection, ruling, authorized remedy, recovery, and score settlement. Recording a case does not send a firing command to a Lane."
        actions={
          <Button size="sm" variant="secondary" disabled={loading || saving} onClick={() => void loadCases()}>
            <RefreshCw size={13} aria-hidden="true" /> Refresh
          </Button>
        }
      />

      {error && <InlineError>{error}</InlineError>}

      <CreateMalfunctionForm
        competitionId={competitionId}
        eventId={eventId}
        relayNumber={relayNumber}
        lanes={lanes}
        linkedSignalIds={linkedSignalIds}
        supportsExceptionalMatchParts={supportsExceptionalMatchParts}
        disabled={disabled || loading || saving}
        onCreate={commands.create}
      />

      <CaseList
        columnsClass="lg:grid-cols-[18rem_minmax(0,1fr)]"
        cases={cases}
        loading={loading}
        emptyText="No malfunction cases."
        selectedCaseId={selectedCaseId}
        onSelect={selectCase}
        renderItem={(value) => (
          <>
            <span className="block text-[13px] font-medium text-vscode-text">
              FP {value.laneChannelSnapshot} · {value.participantNameSnapshot}
            </span>
            <span className="mt-0.5 block truncate text-xs text-vscode-text-muted">
              {sentenceCaseLabel(value.status)} · {sentenceCaseLabel(value.claimMode)} · {value.summary}
            </span>
          </>
        )}
        detail={
          selectedCase && (
            <MalfunctionDetail
              key={selectedCase.id}
              value={selectedCase}
              disabled={disabled || saving}
              onAppend={commands.appendEntry}
              onScoreChanged={() => void loadCases()}
            />
          )
        }
      />
    </div>
  );
}
