import { Printer } from 'lucide-react';
import type { ReactNode } from 'react';

import type { FinalRankedResultDto, RankedResultDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';
import { MixedTeamFinalResultsTable } from '../team-results/MixedTeamFinalResultsTable';

import { FinalResultsTable } from './FinalResultsTable';
import { QualificationResultsTable } from './QualificationResultsTable';
import type { ResultsViewState } from './useResultsView';

/** The actions before Print and the workflow panels after the table of one round layout. */
interface ResultsLayoutTools {
  actions: ReactNode;
  panels: ReactNode;
}

/** Operator controls that `ResultsRound` places around the round tables. The results board has none. */
export interface ResultsTools {
  /** EST backup verification, below the loading and failure messages, the empty qualification and each Final. */
  backupVerification: ReactNode;
  /** Opens the scoring decisions of one result; adds the Decisions column to the round tables. */
  openDecisions: (result: RankedResultDto | FinalRankedResultDto) => void;
  mixedTeamFinal: ResultsLayoutTools;
  final: ResultsLayoutTools;
  qualification: ResultsLayoutTools;
}

/**
 * The results of one event round in their current state: loading, failed, the Mixed Team Final, the individual
 * Final or the qualification with its relay filter, each with Print where it applies.
 */
export function ResultsRound({ view, tools }: { view: ResultsViewState; tools?: ResultsTools }) {
  const {
    isFinal,
    loading,
    error,
    confirmError,
    qualificationResults,
    filteredResults,
    seriesCount,
    selectedRelay,
    availableRelays,
    changeRelay,
    finalResults,
    mixedFinalResults,
    printLoading,
    print,
  } = view;

  if (loading) {
    return (
      <div className="space-y-3">
        <p className="border-y border-vscode-border py-4 text-[13px] text-vscode-text-muted">Loading results…</p>
        {tools?.backupVerification}
      </div>
    );
  }

  if (error) {
    return (
      <div className="space-y-3">
        <InlineError size="13px">{error}</InlineError>
        {tools?.backupVerification}
      </div>
    );
  }

  if (isFinal) {
    if (mixedFinalResults.length > 0) {
      return (
        <div className="space-y-3">
          {tools && <div className="flex justify-end gap-2">{tools.mixedTeamFinal.actions}</div>}
          <MixedTeamFinalResultsTable results={mixedFinalResults} />
          {tools?.backupVerification}
          {tools?.mixedTeamFinal.panels}
        </div>
      );
    }
    if (finalResults.length === 0) {
      return (
        <div className="border-y border-vscode-border py-4">
          <p className="text-[13px] font-medium text-vscode-text">No final results</p>
          <p className="mt-1 text-xs text-vscode-text-muted">Results appear when the final ends.</p>
        </div>
      );
    }

    return (
      <div className="space-y-3">
        <div className="flex items-center justify-end gap-2">
          {tools?.final.actions}
          <Button size="sm" onClick={print} disabled={finalResults.length === 0 || printLoading}>
            <Printer size={14} aria-hidden="true" />
            {printLoading ? 'Opening…' : 'Print'}
          </Button>
        </div>

        {finalResults.some((result) => result.placementReviewRequired) && (
          <div className="border-l-2 border-vscode-warning pl-3 text-[13px] text-vscode-warning">
            One or more Final placements require jury review. Source elimination ranks are preserved until reviewed.
          </div>
        )}

        {tools?.backupVerification}

        <FinalResultsTable results={finalResults} onOpenDecisions={tools?.openDecisions} />
        {tools?.final.panels}
      </div>
    );
  }

  if (qualificationResults.length === 0) {
    return (
      <div className="border-y border-vscode-border py-4">
        <p className="text-[13px] font-medium text-vscode-text">No results</p>
        <p className="mt-1 text-xs text-vscode-text-muted">Results appear when the competition ends.</p>
        {tools?.backupVerification}
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {confirmError && (
        <InlineError size="13px" role="alert">
          {confirmError}
        </InlineError>
      )}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-2">
          <label htmlFor="relay-filter" className="text-base text-vscode-text">
            Relay:
          </label>
          <select
            id="relay-filter"
            value={selectedRelay}
            onChange={changeRelay}
            className="px-2 py-1 text-base bg-vscode-input border border-vscode-border rounded text-vscode-text focus:outline-none"
          >
            <option value="all">All</option>
            {availableRelays.map((relay) => (
              <option key={relay} value={relay}>
                Relay {relay}
              </option>
            ))}
          </select>
        </div>

        <div className="flex items-center gap-2">
          {tools?.qualification.actions}
          <Button size="sm" onClick={print} disabled={filteredResults.length === 0 || printLoading}>
            <Printer size={14} aria-hidden="true" />
            {printLoading ? 'Opening…' : 'Print'}
          </Button>
        </div>
      </div>

      <QualificationResultsTable
        results={filteredResults}
        seriesCount={seriesCount}
        onOpenDecisions={tools?.openDecisions}
      />
      {tools?.qualification.panels}
    </div>
  );
}
