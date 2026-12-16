import { CaseList } from '../shared/cases/CaseList';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';

import { AdjudicationCaseDetail } from './AdjudicationCaseDetail';
import { CreateAdjudicationCaseForm } from './CreateAdjudicationCaseForm';
import { useAdjudicationCases } from './useAdjudicationCases';

export function AdjudicationCasesPanel({ eventId }: { eventId: string }) {
  const { cases, selectedCaseId, selectCase, selectedCase, candidates, loading, saving, error, loadCases, commands } =
    useAdjudicationCases(eventId);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-vscode-text">Adjudication cases</h2>
          <p className="mt-1 text-xs leading-5 text-vscode-text-muted">
            Optional case files link independent decisions, reports, and protests without changing their own ledgers.
          </p>
        </div>
        <Button size="sm" variant="secondary" disabled={loading || saving} onClick={() => void loadCases()}>
          Refresh
        </Button>
      </div>

      {error && <InlineError>{error}</InlineError>}

      <CreateAdjudicationCaseForm eventId={eventId} disabled={saving} onCreate={commands.create} />

      <CaseList
        columnsClass="lg:grid-cols-[17rem_minmax(0,1fr)]"
        cases={cases}
        loading={loading}
        emptyText="No case files."
        selectedCaseId={selectedCaseId}
        onSelect={selectCase}
        renderItem={(value) => (
          <>
            <span className="block text-[13px] font-medium text-vscode-text">{value.subject}</span>
            <span className="mt-0.5 block text-xs text-vscode-text-muted">
              {value.category} · {value.rosterRequest && 'Local case history · '}
              {value.status} · {value.links.length} links
            </span>
          </>
        )}
        detail={
          selectedCase && (
            <AdjudicationCaseDetail value={selectedCase} candidates={candidates} saving={saving} commands={commands} />
          )
        }
      />
    </div>
  );
}
