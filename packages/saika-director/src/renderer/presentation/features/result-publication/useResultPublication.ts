// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { useScopedQuery } from '@/renderer/presentation/hooks/useScopedQuery';
import { resultPublicationService } from '@/renderer/services';
import { errorMessage, ServiceError, unwrap, unwrapData } from '@/renderer/services/serviceError';
import { ErrorCatalog } from '@/shared/errors/ErrorCatalog';
import type { RecordDeadlineRulingPayload } from '@/shared/ipc/contracts/resultPublication.contract';

import { reviewedEntry, statusAfterDeadline, type PublicationConflict } from './publicationConflict';
import { postingInput, postingSummary, type PostingDraft } from './publicationPresentation';

/** Only a Qualification result list is published; a Final is declared. */
const resultScope = 'QUALIFICATION';
const loadFailure = 'Failed to load result publication status';
const commandFailure = 'Publication command failed';

type PublicationResponse = ReturnType<typeof resultPublicationService.publishOfficial>;

/**
 * Owns the Qualification result publication of one event: the journal status, the score protest deadline refresh,
 * the recorded revision, a revision conflict and the publication commands. One busy flag and one error cover the
 * commands and the queries; each clears the error when it starts. Each command resolves `true` when it succeeded.
 */
export function useResultPublication(eventId: string) {
  const { busy: saving, error, setError, run: perform } = useAsyncAction();
  const [refreshing, setRefreshing] = useState(false);
  const [recordedRevision, setRecordedRevision] = useState<string | null>(null);
  const [conflict, setConflict] = useState<PublicationConflict | null>(null);
  const journal = useScopedQuery(eventId, {
    fetch: async () => unwrap(await resultPublicationService.getStatus({ eventId, resultScope })),
    setError,
    failure: loadFailure,
  });
  const status = journal.data;
  const { set: setStatus, visit } = journal;

  const refreshAtDeadline = useCallback(
    async (reviewedRevision: string) => {
      setRefreshing(true);
      setError(null);
      try {
        const refreshed = unwrap(await resultPublicationService.getStatus({ eventId, resultScope }));
        setStatus((shown) => statusAfterDeadline(shown, refreshed, reviewedRevision));
      } catch (caught) {
        if (visit.active) setError(errorMessage(caught, loadFailure));
      } finally {
        setRefreshing(false);
      }
    },
    [eventId, setError, setStatus, visit],
  );

  useEffect(() => {
    if (!status?.canRegisterProtest || !status.protestEndsAt) return;
    const deadline = Date.parse(status.protestEndsAt);
    const reviewedRevision = status.publicationRevision;
    let timeout: number;
    const scheduleRefresh = () => {
      const remaining = deadline - Date.now() + 50;
      if (remaining <= 0) void refreshAtDeadline(reviewedRevision);
      else timeout = window.setTimeout(scheduleRefresh, Math.min(remaining, 2_147_483_647));
    };
    scheduleRefresh();
    return () => window.clearTimeout(timeout);
  }, [refreshAtDeadline, status?.canRegisterProtest, status?.protestEndsAt, status?.publicationRevision]);

  const run = (operation: () => PublicationResponse): Promise<boolean> =>
    perform(async () => {
      setStatus(unwrapData(await operation(), commandFailure));
    }, commandFailure);

  /**
   * Records a publication against the shown journal revision and reloads the journal. A revision conflict keeps the
   * operator's entry for review and shows the current journal with the conflict error.
   */
  const recordPublication = async (operation: () => PublicationResponse, official: string, posting?: string) => {
    const snapshot = status?.currentSnapshotRevision;
    if (!status || !snapshot || conflict) return;
    await perform(async () => {
      try {
        const receipt = unwrapData(await operation(), commandFailure);
        setRecordedRevision(receipt.publicationRevision);
        setStatus(null);
        await journal.reload();
      } catch (caught) {
        if (caught instanceof ServiceError && caught.code === ErrorCatalog.PUBLICATION.REVISION_CONFLICT.code) {
          setConflict(reviewedEntry(status, snapshot, official, posting));
          setStatus(unwrap(await resultPublicationService.getStatus({ eventId, resultScope })));
        }
        throw caught;
      }
    }, commandFailure);
  };

  const commands = {
    publishPreliminary: (officialName: string, posting: PostingDraft) =>
      recordPublication(
        () =>
          resultPublicationService.publishPreliminary({
            eventId,
            resultScope,
            expectedPublicationRevision: status!.publicationRevision,
            officialName,
            posting: postingInput(posting, status!.currentSnapshotRevision!),
          }),
        officialName,
        postingSummary(posting),
      ),
    publishOfficial: (officialName: string) =>
      recordPublication(
        () =>
          resultPublicationService.publishOfficial({
            eventId,
            resultScope,
            expectedPublicationRevision: status!.publicationRevision,
            officialName,
          }),
        officialName,
      ),
    registerProtest: (protestReference: string) =>
      run(() => resultPublicationService.registerProtest({ eventId, resultScope, protestReference })),
    resolveProtest: (input: { protestReference: string; resolution: string; officialName: string }) =>
      run(() => resultPublicationService.resolveProtest({ eventId, resultScope, ...input })),
    recordDeadlineRuling: (facts: Omit<RecordDeadlineRulingPayload, 'preliminaryId' | 'resultScope' | 'eventId'>) =>
      run(() =>
        resultPublicationService.recordDeadlineRuling({
          ...facts,
          eventId,
          resultScope,
          preliminaryId: status!.preliminaryId!,
        }),
      ),
    /** Accepts the shown journal in place of the reviewed one, so that a new entry can be recorded against it. */
    acceptReviewedJournal: () => {
      setConflict(null);
      setError(null);
    },
  };

  return {
    status,
    loading: journal.loading || refreshing,
    saving,
    error,
    recordedRevision,
    conflict,
    reload: journal.reload,
    commands,
  };
}
