import { FileSearch, Plus, RefreshCw, ShieldAlert } from 'lucide-react';
import { useMemo, useState } from 'react';

import { lowerCaseLabel } from '@/renderer/presentation/formatters/enumLabel';
import type { CaseScopePayload } from '@/shared/ipc/contracts';

import { CaseWorkspaceHeader } from '../shared/cases/CaseWorkspaceHeader';
import { CaseWorkspaceLayout } from '../shared/cases/CaseWorkspaceLayout';
import { caseScopeKey, uniqueCaseScopes } from '../shared/cases/caseScopes';
import { Button } from '../shared/common/Button';

import { CaseDetail } from './CaseDetail';
import { CreateCaseForm } from './CreateCaseForm';
import { statusClass, statusLabel } from './examinationPresentation';
import type { TargetExaminationLaneOption } from './examinationTypes';
import { useTargetExaminationCases } from './useTargetExaminationCases';

interface TargetExaminationsPanelProps {
  primaryScope?: CaseScopePayload;
  additionalScopes?: readonly CaseScopePayload[];
  lanes?: readonly TargetExaminationLaneOption[];
  defaultLaneId?: string;
  /** Another panel changed the cases, such as the EST complaint inbox opening one: a new value reloads them. */
  refreshSignal?: number;
}

/** Each workspace visit owns its forms and pending commands. */
export function TargetExaminationsPanel(props: TargetExaminationsPanelProps) {
  return <TargetExaminationWorkspace key={caseScopeKey(props.primaryScope)} {...props} />;
}

function TargetExaminationWorkspace({
  primaryScope,
  additionalScopes = [],
  lanes = [],
  defaultLaneId,
  refreshSignal,
}: TargetExaminationsPanelProps) {
  const { cases, selectedCaseId, selectCase, selectedCase, activeHolds, loading, saving, error, loadCases, commands } =
    useTargetExaminationCases(primaryScope, refreshSignal);
  const [showCreate, setShowCreate] = useState(false);

  const currentScopes = useMemo(
    () => uniqueCaseScopes([...(primaryScope ? [primaryScope] : []), ...additionalScopes]),
    [additionalScopes, primaryScope],
  );

  return (
    <CaseWorkspaceLayout
      header={
        <CaseWorkspaceHeader
          icon={FileSearch}
          title="Target Examination"
          badge={
            activeHolds > 0 && (
              <span className="inline-flex items-center gap-1 rounded-sm border border-vscode-warning/60 px-1.5 py-0.5 text-[11px] font-semibold text-vscode-warning">
                <ShieldAlert size={12} aria-hidden="true" /> {activeHolds} hold{activeHolds === 1 ? '' : 's'}
              </span>
            )
          }
          description="Record target examinations under ISSF 6.10.5–6.10.9. Opening a case protects its data from reset or deletion; recording a decision does not change scores."
          actions={
            <div className="flex gap-2">
              <Button size="sm" variant="secondary" disabled={loading || saving} onClick={() => void loadCases()}>
                <RefreshCw size={13} aria-hidden="true" /> Refresh
              </Button>
              {primaryScope && (
                <Button size="sm" disabled={saving} onClick={() => setShowCreate(true)}>
                  <Plus size={14} aria-hidden="true" /> Open case
                </Button>
              )}
            </div>
          }
        />
      }
      error={error}
      loading={loading}
      loadingText="Loading target examinations…"
      empty={
        !loading &&
        cases.length === 0 &&
        !showCreate && (
          <div className="border-y border-vscode-border py-5">
            <p className="text-[13px] font-medium text-vscode-text">No target-examination cases</p>
            <p className="mt-1 text-xs text-vscode-text-muted">
              {primaryScope
                ? 'Open a case before examining EST records or collecting the items listed by ISSF 6.10.8.'
                : 'No target-examination cases have been recorded in a competition or event workspace.'}
            </p>
          </div>
        )
      }
      cases={cases}
      listLabel="Cases"
      listHeightClass="max-h-[42rem]"
      selectedCaseId={selectedCaseId}
      onSelect={selectCase}
      renderItem={(examination) => (
        <>
          <span className="flex items-center justify-between gap-2 text-[13px] font-medium text-vscode-text">
            {examination.summary}
            <span className={statusClass(examination)}>{statusLabel(examination)}</span>
          </span>
          <span className="mt-0.5 block truncate text-xs text-vscode-text-muted">
            {examination.firingPointNumber ? `Firing point ${examination.firingPointNumber}` : 'Range-wide'} ·{' '}
            {lowerCaseLabel(examination.issueKind)}
          </span>
          <span className="block text-xs text-vscode-dimmed">
            {new Date(examination.occurredAt).toLocaleString()} · {examination.id.slice(0, 8)}
          </span>
        </>
      )}
      detail={
        selectedCase ? (
          <CaseDetail
            key={selectedCase.id}
            examination={selectedCase}
            additionalScopes={additionalScopes}
            saving={saving}
            commands={commands}
          />
        ) : null
      }
      placeholder="Select a target-examination case."
    >
      {showCreate && primaryScope && (
        <CreateCaseForm
          scopes={currentScopes}
          lanes={lanes}
          defaultLaneId={defaultLaneId}
          saving={saving}
          onCancel={() => setShowCreate(false)}
          onCreate={commands.create}
        />
      )}
    </CaseWorkspaceLayout>
  );
}
