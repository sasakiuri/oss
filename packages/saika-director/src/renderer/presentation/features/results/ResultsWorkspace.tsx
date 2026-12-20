import { CheckCircle, ClipboardCheck, FileClock } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { EstBackupVerificationPanel } from '../est-backup-verification/EstBackupVerificationPanel';
import { FinalPlacementReviewPanel } from '../final-placement-review/FinalPlacementReviewPanel';
import { FinalResultDeclarationPanel } from '../result-publication/FinalResultDeclarationPanel';
import { ResultPublicationPanel } from '../result-publication/ResultPublicationPanel';
import { ResultVerificationPanel } from '../result-verification/ResultVerificationPanel';
import { ScoringDecisionPanel } from '../scoring-decisions/ScoringDecisionPanel';
import { Button } from '../shared/common/Button';
import { TeamResultsPanel } from '../team-results/TeamResultsPanel';

import { ResultsRound, type ResultsTools } from './ResultsRound';
import { useResultsView } from './useResultsView';

/** The result workflows the operator opens from the toolbar. Several can be open at once. */
type ResultsTool =
  'verification' | 'publication' | 'finalDeclaration' | 'placementReview' | 'teamResults' | 'backupVerification';

/** The open result workflows; a new event or round closes all of them. */
function useOpenResultsTools() {
  const [openTools, setOpenTools] = useState<ReadonlySet<ResultsTool>>(() => new Set());
  const open = useCallback(
    (tool: ResultsTool) => setOpenTools((current) => (current.has(tool) ? current : new Set(current).add(tool))),
    [],
  );
  const close = useCallback(
    (tool: ResultsTool) =>
      setOpenTools((current) => {
        if (!current.has(tool)) return current;
        const next = new Set(current);
        next.delete(tool);
        return next;
      }),
    [],
  );
  const closeAll = useCallback(() => setOpenTools((current) => (current.size === 0 ? current : new Set())), []);
  return { isOpen: (tool: ResultsTool) => openTools.has(tool), open, close, closeAll };
}

interface ResultsWorkspaceProps {
  eventId: string;
  eventName?: string;
  round?: string;
  /** Hides the operator tools, which leaves the read-only `ResultsView`. */
  readOnly?: boolean;
}

/**
 * The operator's results of one event round: the round tables with the toolbar for confirmation, print, RTS
 * verification, publication, the Final declaration and placement review, team results, EST backup verification
 * and the scoring decisions of each result.
 */
export function ResultsWorkspace({
  eventId,
  eventName,
  round = 'Qualification',
  readOnly = false,
}: ResultsWorkspaceProps) {
  const view = useResultsView(eventId, eventName, round);
  const {
    isFinal,
    filteredResults,
    mixedFinalResults,
    confirmResults,
    refreshQualificationResults,
    refreshFinalResults,
  } = view;
  const [decisionResultId, setDecisionResultId] = useState<string | null>(null);
  const decisionResult =
    decisionResultId === null
      ? undefined
      : (isFinal ? view.finalResults : filteredResults).find((result) => result.id === decisionResultId);
  const tools = useOpenResultsTools();
  const { closeAll } = tools;

  useEffect(() => {
    setDecisionResultId(null);
    closeAll();
  }, [eventId, isFinal, closeAll]);

  const publishedResultIds = useMemo(() => {
    if (isFinal) return [];
    return filteredResults.filter((r) => r.status === 'published').map((r) => r.id);
  }, [filteredResults, isFinal]);

  const handleConfirm = useCallback(async () => {
    if (publishedResultIds.length === 0) {
      return;
    }
    const response = await confirmResults(eventId, publishedResultIds);
    if (response) refreshQualificationResults();
  }, [eventId, publishedResultIds, confirmResults, refreshQualificationResults]);

  if (readOnly) return <ResultsRound view={view} />;

  const verificationButton = (
    <Button size="sm" variant="secondary" onClick={() => tools.open('verification')}>
      <ClipboardCheck size={14} aria-hidden="true" />
      RTS verification
    </Button>
  );
  const finalDeclarationButton = (
    <Button size="sm" variant="secondary" onClick={() => tools.open('finalDeclaration')}>
      <FileClock size={14} aria-hidden="true" />
      Results final
    </Button>
  );
  const finalModals = (
    <>
      {tools.isOpen('verification') && (
        <ResultVerificationPanel
          eventId={eventId}
          eventName={eventName}
          resultScope="FINAL"
          onClose={() => tools.close('verification')}
        />
      )}
      {tools.isOpen('finalDeclaration') && (
        <FinalResultDeclarationPanel
          eventId={eventId}
          eventName={eventName}
          onClose={() => tools.close('finalDeclaration')}
        />
      )}
    </>
  );

  const resultsTools: ResultsTools = {
    backupVerification: (
      <div className="space-y-3">
        <Button size="sm" variant="secondary" onClick={() => tools.open('backupVerification')}>
          EST backup verification
        </Button>
        {tools.isOpen('backupVerification') && (
          <EstBackupVerificationPanel
            key={`${eventId}:${round}`}
            eventId={eventId}
            resultScope={isFinal ? 'FINAL' : 'QUALIFICATION'}
            initialKind={isFinal && mixedFinalResults.length > 0 ? 'MIXED_TEAM' : 'INDIVIDUAL'}
            onClose={() => tools.close('backupVerification')}
          />
        )}
      </div>
    ),
    openDecisions: (result) => setDecisionResultId(result.id),
    mixedTeamFinal: {
      actions: (
        <>
          {verificationButton}
          {finalDeclarationButton}
        </>
      ),
      panels: finalModals,
    },
    final: {
      actions: (
        <>
          <Button size="sm" variant="secondary" onClick={() => tools.open('placementReview')}>
            <ClipboardCheck size={14} aria-hidden="true" />
            Review placements
          </Button>
          {verificationButton}
          {finalDeclarationButton}
        </>
      ),
      panels: (
        <>
          {decisionResult && (
            <ScoringDecisionPanel
              result={decisionResult}
              resultScope="FINAL"
              onClose={() => setDecisionResultId(null)}
              onChanged={() => void refreshFinalResults()}
            />
          )}
          {tools.isOpen('placementReview') && (
            <FinalPlacementReviewPanel
              eventId={eventId}
              eventName={eventName}
              onClose={() => tools.close('placementReview')}
              onChanged={() => void refreshFinalResults()}
            />
          )}
          {finalModals}
        </>
      ),
    },
    qualification: {
      actions: (
        <>
          <Button size="sm" onClick={handleConfirm} disabled={publishedResultIds.length === 0}>
            <CheckCircle size={14} aria-hidden="true" />
            Confirm ({publishedResultIds.length})
          </Button>
          {verificationButton}
          <Button size="sm" variant="secondary" onClick={() => tools.open('publication')}>
            <FileClock size={14} aria-hidden="true" />
            Publication
          </Button>
          <Button size="sm" variant="secondary" onClick={() => tools.open('teamResults')}>
            Team results
          </Button>
          <Button size="sm" variant="secondary" onClick={() => tools.open('backupVerification')}>
            EST backup
          </Button>
        </>
      ),
      panels: (
        <>
          {decisionResult && (
            <ScoringDecisionPanel
              result={decisionResult}
              resultScope="QUALIFICATION"
              onClose={() => setDecisionResultId(null)}
              onChanged={refreshQualificationResults}
            />
          )}
          {tools.isOpen('verification') && (
            <ResultVerificationPanel
              eventId={eventId}
              eventName={eventName}
              resultScope="QUALIFICATION"
              onClose={() => tools.close('verification')}
            />
          )}
          {tools.isOpen('publication') && (
            <ResultPublicationPanel
              eventId={eventId}
              eventName={eventName}
              onClose={() => tools.close('publication')}
            />
          )}
          {tools.isOpen('teamResults') && (
            <TeamResultsPanel eventId={eventId} onClose={() => tools.close('teamResults')} />
          )}
          {tools.isOpen('backupVerification') && (
            <EstBackupVerificationPanel
              key={`${eventId}:${round}`}
              eventId={eventId}
              onClose={() => tools.close('backupVerification')}
            />
          )}
        </>
      ),
    },
  };

  return <ResultsRound view={view} tools={resultsTools} />;
}
