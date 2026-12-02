import { ResultNoticePanel } from './ResultNoticePanel';
import { Clock3, FileCheck2, History, TriangleAlert } from 'lucide-react';
import { useCallback, useEffect, useState, type FormEvent } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { resultPublicationService } from '@/renderer/services';
import { errorMessage, ServiceError, unwrap, unwrapData } from '@/renderer/services/serviceError';
import { ErrorCatalog } from '@/shared/errors/ErrorCatalog';
import type { ResultPublicationStatusDto } from '@/shared/ipc/contracts';

import { ObservationReviewsPanel } from '../observation-reviews/ObservationReviewsPanel';
import { PublicationRowChanges } from './PublicationRowChanges';
import { RevisedPostingRulingForm } from './RevisedPostingRulingForm';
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
  const [status, setStatus] = useState<ResultPublicationStatusDto | null>(null);
  const [loading, setLoading] = useState(true);
  const { busy: saving, error, setError, run: perform } = useAsyncAction();
  const [officialName, setOfficialName] = useState('');
  const [postingLocation, setPostingLocation] = useState('');
  const [postingReference, setPostingReference] = useState('');
  const [postingTimeMode, setPostingTimeMode] = useState('NOW');
  const [postingTime, setPostingTime] = useState('');
  const [protestReference, setProtestReference] = useState('');
  const [selectedProtest, setSelectedProtest] = useState<string | null>(null);
  const [resolution, setResolution] = useState('');

  const [recordedRevision, setRecordedRevision] = useState<string | null>(null);
  const [conflict, setConflict] = useState<{
    revision: string;
    historyLength: number;
    snapshot: string;
    rows: ResultPublicationStatusDto['currentRows'];
    official: string;
    posting?: string;
  } | null>(null);

  const loadStatus = useCallback(
    async (atDeadline?: string) => {
      setLoading(true);
      setError(null);
      try {
        const response = await resultPublicationService.getStatus({
          eventId,
          resultScope: 'QUALIFICATION',
        });
        const latest = unwrap(response);
        // A timer may refresh deadline eligibility, but only an operator can accept a new journal revision.
        if (atDeadline === undefined || latest.publicationRevision === atDeadline) {
          setStatus((previous) =>
            atDeadline !== undefined &&
            (previous?.publicationRevision !== atDeadline ||
              previous.currentSnapshotRevision !== latest.currentSnapshotRevision)
              ? previous
              : latest,
          );
        }
      } catch (caught) {
        setError(errorMessage(caught, 'Failed to load result publication status'));
      } finally {
        setLoading(false);
      }
    },
    [eventId],
  );

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  useEffect(() => {
    if (!status?.canRegisterProtest || !status.protestEndsAt) return;
    const deadline = Date.parse(status.protestEndsAt);
    let timeout: number;
    const scheduleRefresh = () => {
      const remaining = deadline - Date.now() + 50;
      if (remaining <= 0) void loadStatus(status.publicationRevision);
      else timeout = window.setTimeout(scheduleRefresh, Math.min(remaining, 2_147_483_647));
    };
    scheduleRefresh();
    return () => window.clearTimeout(timeout);
  }, [loadStatus, status?.canRegisterProtest, status?.protestEndsAt, status?.publicationRevision]);

  const run = useCallback(
    (operation: () => ReturnType<typeof resultPublicationService.publishOfficial>): Promise<boolean> =>
      perform(async () => {
        setStatus(unwrapData(await operation(), 'Publication command failed'));
      }, 'Publication command failed'),
    [perform],
  );

  const recordPublication = async (
    operation: () => ReturnType<typeof resultPublicationService.publishOfficial>,
    posting?: string,
  ) => {
    if (!status?.currentSnapshotRevision || conflict) return;
    await perform(async () => {
      try {
        const receipt = unwrapData(await operation(), 'Publication command failed');
        setRecordedRevision(receipt.publicationRevision);
        setStatus(null);
        await loadStatus();
      } catch (caught) {
        if (caught instanceof ServiceError && caught.code === ErrorCatalog.PUBLICATION.REVISION_CONFLICT.code) {
          setConflict({
            revision: status.publicationRevision,
            historyLength: status.history.length,
            snapshot: status.currentSnapshotRevision!,
            official: officialName,
            rows: status.currentRows,
            posting,
          });
          setStatus(unwrap(await resultPublicationService.getStatus({ eventId, resultScope: 'QUALIFICATION' })));
        }
        throw caught;
      }
    }, 'Publication command failed');
  };

  const publishPreliminary = () =>
    recordPublication(
      () =>
        resultPublicationService.publishPreliminary({
          eventId,
          resultScope: 'QUALIFICATION',
          expectedPublicationRevision: status!.publicationRevision,
          officialName,
          posting: {
            snapshotRevision: status!.currentSnapshotRevision!,
            location: postingLocation.trim(),
            ...(postingReference.trim() ? { reference: postingReference.trim() } : {}),
            ...(postingTimeMode === 'EARLIER' ? { postedAt: new Date(postingTime).toISOString() } : {}),
          },
        }),
      [postingLocation, postingReference, postingTimeMode === 'EARLIER' ? postingTime : 'Displayed now']
        .filter(Boolean)
        .join(' · '),
    );

  const registerProtest = useCallback(
    async (event: FormEvent) => {
      event.preventDefault();
      const succeeded = await run(() =>
        resultPublicationService.registerProtest({
          eventId,
          resultScope: 'QUALIFICATION',
          protestReference,
        }),
      );
      if (succeeded) setProtestReference('');
    },
    [eventId, protestReference, run],
  );

  const resolveProtest = useCallback(async () => {
    if (!selectedProtest) return;
    const succeeded = await run(() =>
      resultPublicationService.resolveProtest({
        eventId,
        resultScope: 'QUALIFICATION',
        protestReference: selectedProtest,
        resolution,
        officialName,
      }),
    );
    if (succeeded) {
      setSelectedProtest(null);
      setResolution('');
    }
  }, [eventId, officialName, resolution, run, selectedProtest]);

  const publishOfficial = () =>
    recordPublication(() =>
      resultPublicationService.publishOfficial({
        eventId,
        resultScope: 'QUALIFICATION',
        expectedPublicationRevision: status!.publicationRevision,
        officialName,
      }),
    );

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
          <Button size="sm" disabled={saving} onClick={() => void loadStatus()}>
            Reload journal
          </Button>
        ) : (
          <>
            <section className="grid gap-3 sm:grid-cols-3">
              <Summary label="Status" value={status.status.replaceAll('_', ' ')} />
              <Summary label="Preliminary posted" value={formatDate(status.postedAt)} />
              <Summary
                label="Score protest ends"
                value={status.status === 'DEADLINE_REVIEW' ? 'Under review' : formatDate(status.protestEndsAt)}
              />
            </section>

            {!status.publicationCurrent && status.preliminaryId && (
              <div className="flex gap-2 border-l-2 border-vscode-warning pl-3 text-xs text-vscode-warning">
                <TriangleAlert size={15} className="shrink-0" aria-hidden="true" />
                {status.status === 'OFFICIAL'
                  ? 'The Official publication requires review because its result revision, RTS approval, or an operational blocker is no longer current. The journal remains unchanged; follow the event correction procedure.'
                  : 'The result list changed after preliminary publication. Publish the current revision again.'}
              </div>
            )}

            {conflict && (
              <section
                aria-label="Publication conflict"
                className="space-y-2 border-l-2 border-vscode-warning pl-3 text-xs"
              >
                <h3 className="font-semibold">Review competing publication entries</h3>
                <p>
                  Reviewed journal revision {conflict.revision} · Current revision {status.publicationRevision}
                </p>
                <p className="break-all">
                  Your {conflict.posting ? 'preliminary posting' : 'official publication'} · {conflict.official} ·{' '}
                  {conflict.snapshot}
                  {conflict.posting && ` · ${conflict.posting}`}
                </p>
                {status.publicationRevision === conflict.revision ? (
                  <Button size="sm" disabled={saving} onClick={() => void loadStatus()}>
                    Reload journal
                  </Button>
                ) : (
                  <>
                    <PublicationRowChanges draft={conflict.rows} published={status.publishedRows} />
                    {status.currentSnapshotRevision !== conflict.snapshot &&
                      status.currentSnapshotRevision !== status.publicationSnapshotRevision && (
                        <PublicationRowChanges draft={status.currentRows} published={status.publishedRows} current />
                      )}
                  </>
                )}
              </section>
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
              <fieldset className="space-y-3 border-t border-vscode-border pt-4" disabled={saving}>
                <legend className="text-[13px] font-semibold">Preliminary posting</legend>
                <p className="text-xs text-vscode-text-muted">
                  Record when and where this revision was posted. A corrected posting requires a deadline review.
                </p>
                {status.currentSnapshotRevision && (
                  <p className="break-all text-xs">Current result list revision · {status.currentSnapshotRevision}</p>
                )}
                <label className="block text-xs">
                  Posting destination
                  <input
                    className={`${fullWidthInputClass} mt-1`}
                    value={postingLocation}
                    maxLength={300}
                    onChange={(event) => setPostingLocation(event.target.value)}
                  />
                </label>
                <label className="block text-xs">
                  Posting time
                  <select
                    className={`${fullWidthInputClass} mt-1`}
                    value={postingTimeMode}
                    onChange={(event) => setPostingTimeMode(event.target.value)}
                  >
                    <option value="NOW">Displayed now</option>
                    <option value="EARLIER">Record an earlier posting</option>
                  </select>
                </label>
                {postingTimeMode === 'EARLIER' && (
                  <label className="block text-xs">
                    Actual posting time (local)
                    <input
                      className={`${fullWidthInputClass} mt-1`}
                      type="datetime-local"
                      step="1"
                      value={postingTime}
                      onChange={(event) => setPostingTime(event.target.value)}
                    />
                  </label>
                )}
                <label className="block text-xs">
                  Posting reference (optional)
                  <input
                    className={`${fullWidthInputClass} mt-1`}
                    value={postingReference}
                    maxLength={1000}
                    onChange={(event) => setPostingReference(event.target.value)}
                  />
                </label>
              </fieldset>
            )}

            <section className="flex flex-wrap gap-2 border-t border-vscode-border pt-4">
              <Button
                size="sm"
                variant="secondary"
                disabled={
                  saving ||
                  conflict !== null ||
                  !officialName.trim() ||
                  !postingLocation.trim() ||
                  !status.currentSnapshotRevision ||
                  (postingTimeMode === 'EARLIER' && !postingTime) ||
                  status.status === 'OFFICIAL' ||
                  (status.preliminaryId !== null && status.publicationCurrent)
                }
                onClick={publishPreliminary}
              >
                <Clock3 size={14} aria-hidden="true" />
                {status.preliminaryId ? 'Record revised posting' : 'Record preliminary posting'}
              </Button>
              <Button
                size="sm"
                disabled={saving || conflict !== null || !officialName.trim() || !status.canPublishOfficial}
                onClick={publishOfficial}
              >
                <FileCheck2 size={14} aria-hidden="true" />
                Publish official results
              </Button>
            </section>

            {status.status !== 'DRAFT' && status.status !== 'OFFICIAL' && (
              <section className="space-y-3 border-t border-vscode-border pt-4">
                <h3 className="text-[13px] font-semibold text-vscode-text">Score protests</h3>
                {status.status === 'DEADLINE_REVIEW' && (
                  <p className="text-xs text-vscode-text-muted">
                    Record filings as received while the responsible authority reviews the deadline.
                  </p>
                )}
                {status.canRegisterProtest ? (
                  <form className="flex gap-2" onSubmit={registerProtest}>
                    <input
                      aria-label="Score protest reference"
                      className={fullWidthInputClass}
                      placeholder="Form P / protest reference"
                      required
                      value={protestReference}
                      onChange={(event) => setProtestReference(event.target.value)}
                    />
                    <Button type="submit" size="sm" disabled={saving || !protestReference.trim()}>
                      Register
                    </Button>
                  </form>
                ) : (
                  <p className="text-xs text-vscode-text-muted">The score protest registration window is closed.</p>
                )}

                {status.openProtestReferences.map((reference) => (
                  <div key={reference} className="rounded-[3px] border border-vscode-warning/50 p-3 text-xs">
                    <div className="flex items-center justify-between gap-3">
                      <span className="font-semibold text-vscode-warning">{reference}</span>
                      <Button
                        size="sm"
                        variant="secondary"
                        disabled={saving}
                        onClick={() => setSelectedProtest(reference)}
                      >
                        Resolve
                      </Button>
                    </div>
                    {selectedProtest === reference && (
                      <div className="mt-3 space-y-2">
                        <textarea
                          aria-label={`Resolution for ${reference}`}
                          className={`${fullWidthInputClass} min-h-16 resize-y`}
                          required
                          value={resolution}
                          onChange={(event) => setResolution(event.target.value)}
                        />
                        <Button
                          size="sm"
                          disabled={saving || !resolution.trim() || !officialName.trim()}
                          onClick={resolveProtest}
                        >
                          Append resolution
                        </Button>
                      </div>
                    )}
                  </div>
                ))}
              </section>
            )}

            {status.status === 'DEADLINE_REVIEW' && status.preliminaryId && (
              <RevisedPostingRulingForm
                key={status.preliminaryId}
                busy={saving}
                onRecord={(facts) =>
                  run(() =>
                    resultPublicationService.recordDeadlineRuling({
                      ...facts,
                      eventId,
                      resultScope: status.resultScope,
                      preliminaryId: status.preliminaryId!,
                    }),
                  )
                }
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

            <section className="space-y-2 border-t border-vscode-border pt-4">
              <div className="flex items-center gap-2">
                <History size={15} aria-hidden="true" />
                <h3 className="text-[13px] font-semibold text-vscode-text">Append-only history</h3>
              </div>
              {status.history.length === 0 ? (
                <p className="text-xs text-vscode-text-muted">No publication entries yet.</p>
              ) : (
                <ol className="space-y-1 text-xs text-vscode-text-muted">
                  {status.history.map((entry, index) => (
                    <li key={entry.id}>
                      {conflict && index === conflict.historyLength && (
                        <strong className="block text-vscode-warning">Added since your review</strong>
                      )}
                      {formatDate(entry.recordedAt)} · {entry.type.replaceAll('_', ' ')}
                      {entry.type === 'PRELIMINARY_PUBLISHED' && (
                        <span>
                          {' '}
                          · {entry.officialName} · Posted {formatDate(entry.postedAt)}
                          {entry.postingLocation ? ` · ${entry.postingLocation}` : ''}
                          {entry.protestEndsAt
                            ? ` · Recorded deadline ${entry.protestEndsAt} (UTC)`
                            : ' · Deadline pending review'}
                          {entry.postingReference ? ` · ${entry.postingReference}` : ''}
                        </span>
                      )}
                      {(entry.type === 'PRELIMINARY_PUBLISHED' || entry.type === 'OFFICIAL_PUBLISHED') && (
                        <span className="break-all">
                          {entry.type === 'OFFICIAL_PUBLISHED' &&
                            ` · ${entry.officialName} · Approval ${entry.approvalId}`}
                          {' · Result revision '}
                          {entry.snapshotRevision}
                        </span>
                      )}
                      {entry.type === 'PROTEST_REGISTERED' && ` · ${entry.protestReference}`}
                      {entry.type === 'PROTEST_RESOLVED' &&
                        ` · ${entry.protestReference} · ${entry.officialName} · ${entry.resolution}`}
                      {entry.type === 'DEADLINE_RULING_RECORDED' && (
                        <span>
                          {' '}
                          · Deadline {formatDate(entry.protestEndsAt)} · {entry.issuedBy} · {entry.ruleReference} ·{' '}
                          {entry.reason} · {entry.evidenceReference} · Recorded by {entry.recordedBy}
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
              )}
              {conflict && status.publicationRevision !== conflict.revision && (
                <Button
                  size="sm"
                  disabled={saving}
                  onClick={() => {
                    setConflict(null);
                    setError(null);
                  }}
                >
                  Use reviewed journal
                </Button>
              )}
            </section>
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

function Summary({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-[3px] border border-vscode-border p-3">
      <p className="text-xs text-vscode-text-muted">{label}</p>
      <p className="mt-1 text-[13px] font-semibold text-vscode-text">{value}</p>
    </div>
  );
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleString(undefined, { timeZoneName: 'short' }) : '—';
}
