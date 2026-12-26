// SPDX-License-Identifier: Apache-2.0
import { ClockAlert, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import type { RangeInterruptionPhaseDto, CaseScopePayload } from '@/shared/ipc/contracts';

import { CaseWorkspaceHeader } from '../shared/cases/CaseWorkspaceHeader';
import { CaseWorkspaceLayout } from '../shared/cases/CaseWorkspaceLayout';
import { uniqueCaseScopes } from '../shared/cases/caseScopes';
import { Button } from '../shared/common/Button';

import { CreateInterruptionForm } from './CreateInterruptionForm';
import { InterruptionDetail } from './InterruptionDetail';
import { statusClass } from './interruptionFormatting';
import { type RangeInterruptionLaneOption, type DetailAction } from './interruptionPresentationTypes';
import { useRangeInterruptionCases } from './useRangeInterruptionCases';
import { lowerCaseLabel } from '@/renderer/presentation/formatters/enumLabel';

export function RangeInterruptionsPanel({
  primaryScope,
  additionalScopes = [],
  lanes = [],
  competitionId,
  defaultLaneId,
  defaultPhase = 'MATCH',
  defaultRemainingSeconds = 0,
  qualificationTimedTargetCompetitionTypeId,
}: RangeInterruptionsPanelProps) {
  const { cases, selectedCaseId, selectCase, selectedCase, activeHolds, loading, saving, error, loadCases, commands } =
    useRangeInterruptionCases(primaryScope);
  const [showCreate, setShowCreate] = useState(false);
  const [detailAction, setDetailAction] = useState<DetailAction>(null);

  useEffect(() => {
    setShowCreate(false);
    setDetailAction(null);
  }, [primaryScope?.scopeType, primaryScope?.scopeId]);

  const scopes = useMemo(
    () => uniqueCaseScopes([...(primaryScope ? [primaryScope] : []), ...additionalScopes]),
    [additionalScopes, primaryScope],
  );

  return (
    <CaseWorkspaceLayout
      header={
        <CaseWorkspaceHeader
          icon={ClockAlert}
          title="Range Interruptions"
          badge={
            activeHolds > 0 && (
              <span className="inline-flex items-center gap-1 rounded-sm border border-vscode-warning/60 px-1.5 py-0.5 text-[11px] font-semibold text-vscode-warning">
                <ShieldAlert size={12} aria-hidden="true" /> {activeHolds} active
              </span>
            )
          }
          description="Record interruptions under ISSF 6.10.9 / 6.11.3. An official must confirm and record each time grant."
          actions={
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={loading || saving} onClick={() => void loadCases()}>
                <RefreshCw size={13} aria-hidden="true" /> Refresh
              </Button>
              {primaryScope && (
                <Button size="sm" disabled={saving} onClick={() => setShowCreate(true)}>
                  <Plus size={14} aria-hidden="true" /> Open record
                </Button>
              )}
            </div>
          }
        />
      }
      error={error}
      loading={loading}
      loadingText="Loading interruption records…"
      empty={
        !loading &&
        cases.length === 0 &&
        !showCreate && (
          <div className="border-y border-vscode-border py-5">
            <p className="text-[13px] font-medium text-vscode-text">No interruption records</p>
            <p className="mt-1 text-xs text-vscode-text-muted">
              {primaryScope
                ? 'Open a record when firing is interrupted. Creating the record alone does not send a Lane command.'
                : 'No interruption records have been retained in a competition or event workspace.'}
            </p>
          </div>
        )
      }
      cases={cases}
      listLabel="Records"
      listHeightClass="max-h-[48rem]"
      selectedCaseId={selectedCaseId}
      onSelect={(caseId) => {
        selectCase(caseId);
        setDetailAction(null);
      }}
      renderItem={(interruption) => (
        <>
          <span className="flex items-center justify-between gap-2 text-[13px] font-medium text-vscode-text">
            <span className="truncate">{interruption.summary}</span>
            <span className={statusClass(interruption.status)}>{lowerCaseLabel(interruption.status)}</span>
          </span>
          <span className="mt-0.5 block truncate text-xs text-vscode-text-muted">
            {interruption.firingPointNumber ? `Firing point ${interruption.firingPointNumber}` : 'Range-wide'} ·{' '}
            {lowerCaseLabel(interruption.cause)}
          </span>
          <span className="block text-xs text-vscode-dimmed">
            {new Date(interruption.startedAt).toLocaleString()} · {interruption.id.slice(0, 8)}
          </span>
        </>
      )}
      detail={
        selectedCase ? (
          <InterruptionDetail
            interruption={selectedCase}
            additionalScopes={additionalScopes}
            lanes={lanes}
            competitionId={competitionId}
            saving={saving}
            action={detailAction}
            onAction={setDetailAction}
            commands={commands}
          />
        ) : null
      }
      placeholder="Select an interruption record."
    >
      {showCreate && primaryScope && (
        <CreateInterruptionForm
          scopes={scopes}
          lanes={lanes}
          defaultLaneId={defaultLaneId}
          defaultPhase={defaultPhase}
          defaultRemainingSeconds={defaultRemainingSeconds}
          qualificationTimedTargetCompetitionTypeId={qualificationTimedTargetCompetitionTypeId}
          saving={saving}
          onCancel={() => setShowCreate(false)}
          onCreate={async (input) => {
            if (await commands.create(input)) setShowCreate(false);
          }}
        />
      )}
    </CaseWorkspaceLayout>
  );
}

interface RangeInterruptionsPanelProps {
  primaryScope?: CaseScopePayload;
  additionalScopes?: readonly CaseScopePayload[];
  lanes?: readonly RangeInterruptionLaneOption[];
  competitionId?: string;
  defaultLaneId?: string;
  defaultPhase?: RangeInterruptionPhaseDto;
  defaultRemainingSeconds?: number;
  qualificationTimedTargetCompetitionTypeId?: string;
}

export type { RangeInterruptionLaneOption } from './interruptionPresentationTypes';
