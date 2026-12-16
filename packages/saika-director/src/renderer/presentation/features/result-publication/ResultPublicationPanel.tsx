import { ResultNoticePanel } from './ResultNoticePanel';
import { Clock3, FileCheck2 } from 'lucide-react';
import { useState, type FormEvent } from 'react';

import { ObservationReviewsPanel } from '../observation-reviews/ObservationReviewsPanel';
import { PreliminaryPostingFields } from './PreliminaryPostingFields';
import { PublicationConflictReview } from './PublicationConflictReview';
import { PublicationHistory } from './PublicationHistory';
import { emptyPostingDraft, type PostingDraft } from './publicationPresentation';
import { PublicationStatusSummary } from './PublicationStatusSummary';
import { RevisedPostingRulingForm } from './RevisedPostingRulingForm';
import { ScoreProtests } from './ScoreProtests';
import { useResultPublication } from './useResultPublication';
import { Button } from '../shared/common/Button';
import { Modal } from '../shared/common/Modal';
import { fullWidthInputClass } from '@/renderer/presentation/features/shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';

interface ResultPublicationPanelProps {
  eventId: string;
  eventName?: string;
  onClose: () => void;
}

export function ResultPublicationPanel({ eventId, eventName, onClose }: ResultPublicationPanelProps) {
  const { status, loading, saving, error, recordedRevision, conflict, reload, commands } =
    useResultPublication(eventId);
  const [officialName, setOfficialName] = useState('');
  const [posting, setPosting] = useState<PostingDraft>(emptyPostingDraft);
  const [protestReference, setProtestReference] = useState('');
  const [selectedProtest, setSelectedProtest] = useState<string | null>(null);
  const [resolution, setResolution] = useState('');

  const registerProtest = async (event: FormEvent) => {
    event.preventDefault();
    if (await commands.registerProtest(protestReference)) setProtestReference('');
  };

  const resolveProtest = async () => {
    if (!selectedProtest) return;
    if (await commands.resolveProtest({ protestReference: selectedProtest, resolution, officialName })) {
      setSelectedProtest(null);
      setResolution('');
    }
  };

  return (
    <Modal isOpen onClose={onClose} title={`Result publication${eventName ? ` — ${eventName}` : ''}`} size="xl">
      <div className="space-y-4">
        {error && <InlineError as="div">{error}</InlineError>}
        {recordedRevision && (
          <p role="status" className="text-xs">
            Publication recorded at journal revision {recordedRevision}.
          </p>
        )}
        {loading ? (
          <p className="text-[13px] text-vscode-text-muted">Loading publication status…</p>
        ) : !status ? (
          <Button size="sm" disabled={saving} onClick={() => void reload()}>
            Reload journal
          </Button>
        ) : (
          <>
            <PublicationStatusSummary status={status} />

            {conflict && (
              <PublicationConflictReview
                conflict={conflict}
                status={status}
                busy={saving}
                onReload={() => void reload()}
              />
            )}

            <label className="block text-xs text-vscode-text-muted">
              Responsible official
              <input
                aria-label="Result publication official"
                className={`${fullWidthInputClass} mt-1`}
                value={officialName}
                onChange={(event) => setOfficialName(event.target.value)}
              />
            </label>

            {status.status !== 'OFFICIAL' && (
              <PreliminaryPostingFields
                snapshotRevision={status.currentSnapshotRevision}
                posting={posting}
                busy={saving}
                onChange={(change) => setPosting((current) => ({ ...current, ...change }))}
              />
            )}

            <section className="flex flex-wrap gap-2 border-t border-vscode-border pt-4">
              <Button
                size="sm"
                variant="secondary"
                disabled={
                  saving ||
                  conflict !== null ||
                  !officialName.trim() ||
                  !posting.location.trim() ||
                  !status.currentSnapshotRevision ||
                  (posting.timeMode === 'EARLIER' && !posting.time) ||
                  status.status === 'OFFICIAL' ||
                  (status.preliminaryId !== null && status.publicationCurrent)
                }
                onClick={() => void commands.publishPreliminary(officialName, posting)}
              >
                <Clock3 size={14} aria-hidden="true" />
                {status.preliminaryId ? 'Record revised posting' : 'Record preliminary posting'}
              </Button>
              <Button
                size="sm"
                disabled={saving || conflict !== null || !officialName.trim() || !status.canPublishOfficial}
                onClick={() => void commands.publishOfficial(officialName)}
              >
                <FileCheck2 size={14} aria-hidden="true" />
                Publish official results
              </Button>
            </section>

            {status.status !== 'DRAFT' && status.status !== 'OFFICIAL' && (
              <ScoreProtests
                status={status}
                busy={saving}
                officialName={officialName}
                protestReference={protestReference}
                onProtestReferenceChange={setProtestReference}
                onRegister={(event) => void registerProtest(event)}
                selectedProtest={selectedProtest}
                onSelectProtest={setSelectedProtest}
                resolution={resolution}
                onResolutionChange={setResolution}
                onResolve={() => void resolveProtest()}
              />
            )}

            {status.status === 'DEADLINE_REVIEW' && status.preliminaryId && (
              <RevisedPostingRulingForm
                key={status.preliminaryId}
                busy={saving}
                onRecord={commands.recordDeadlineRuling}
              />
            )}

            {status.issues.length > 0 && (
              <section className="space-y-2 border-t border-vscode-border pt-4">
                <h3 className="text-[13px] font-semibold text-vscode-text">
                  {status.status === 'OFFICIAL' ? 'Official publication review' : 'Official publication blockers'}
                </h3>
                <ul className="list-disc space-y-1 pl-5 text-xs text-vscode-text-muted">
                  {status.issues.map((issue) => (
                    <li key={issue}>{issue}</li>
                  ))}
                </ul>
              </section>
            )}

            <PublicationHistory
              status={status}
              conflict={conflict}
              busy={saving}
              onAcceptJournal={commands.acceptReviewedJournal}
            />
          </>
        )}
      </div>
      <ResultNoticePanel key={status?.publicationRevision} eventId={eventId} resultScope="QUALIFICATION" />
      <details className="mt-4">
        <summary className="cursor-pointer text-sm">Review target observations</summary>
        <ObservationReviewsPanel key={eventId} eventId={eventId} resultScope="QUALIFICATION" />
      </details>
    </Modal>
  );
}
