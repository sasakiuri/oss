import { useCallback, useEffect, useRef, useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { observationReviewsService } from '@/renderer/services';
import { unwrap } from '@/renderer/services/serviceError';
import type { ObservationReviewItemDto, ResultScope } from '@/shared/ipc/contracts';

/** The review the official records for an observation. */
export interface ObservationReviewDraft {
  readonly action: 'NO_SCORE_CHANGE' | 'SCORE_CORRECTION' | 'REOPEN';
  readonly correctionId: string;
  readonly officialName: string;
  readonly statement: string;
}

/**
 * Owns the target observation reviews of a competition, or of an event's result scope: the observations, read when
 * the panel opens, on `refresh` and after a recorded review, and the record command. Only the newest read stores its
 * response, and none after the scope changed or the panel unmounted; a successful read clears the error.
 */
export function useObservationReviews(
  competitionId: string | undefined,
  eventId: string | undefined,
  resultScope: ResultScope | undefined,
) {
  const [items, setItems] = useState<ObservationReviewItemDto[]>([]);
  const { busy, error, setError, run } = useAsyncAction();
  const generation = useRef(0);
  const refresh = useCallback(async () => {
    const request = ++generation.current;
    try {
      const response = await (competitionId
        ? observationReviewsService.list({ competitionId })
        : observationReviewsService.listEvent({ eventId: eventId!, resultScope: resultScope! }));
      if (request !== generation.current) return;
      setItems(unwrap(response));
      setError(null);
    } catch (caught) {
      if (request === generation.current) setError(String(caught));
    }
  }, [competitionId, eventId, resultScope]);
  useEffect(() => {
    void refresh();
    return () => {
      generation.current++;
    };
  }, [refresh]);

  /** Records the review of the observation; `onRecorded` runs before the observations are read again. */
  const record = async (
    selected: ObservationReviewItemDto | undefined,
    { action, correctionId, officialName, statement }: ObservationReviewDraft,
    onRecorded: () => void,
  ) => {
    if (!selected) return;
    await run(async () => {
      const response = await observationReviewsService.record({
        id: crypto.randomUUID(),
        competitionId: selected.subject.competitionId,
        subjectId: selected.subject.id,
        subjectRevision: selected.subject.revision,
        previousReviewId: selected.latest?.id ?? null,
        action,
        correctionId: action === 'SCORE_CORRECTION' ? correctionId : null,
        officialName,
        statement,
      });
      unwrap(response);
      onRecorded();
      await refresh();
    });
  };

  return { items, busy, error, refresh, record };
}
