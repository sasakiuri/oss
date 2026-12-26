// SPDX-License-Identifier: Apache-2.0
import type { PublishPreliminaryResultsPayload } from '@/shared/ipc/contracts/resultPublication.contract';

/** Where and when the operator posted the preliminary result list, as the form holds it. */
export interface PostingDraft {
  readonly location: string;
  readonly reference: string;
  /** `NOW` for a list displayed now, `EARLIER` to record an earlier posting at `time`. */
  readonly timeMode: string;
  /** A `datetime-local` value. */
  readonly time: string;
}

export const emptyPostingDraft: PostingDraft = { location: '', reference: '', timeMode: 'NOW', time: '' };

/** The posting of a preliminary publication for the result list revision `snapshotRevision`. */
export function postingInput(
  draft: PostingDraft,
  snapshotRevision: string,
): PublishPreliminaryResultsPayload['posting'] {
  return {
    snapshotRevision,
    location: draft.location.trim(),
    ...(draft.reference.trim() ? { reference: draft.reference.trim() } : {}),
    ...(draft.timeMode === 'EARLIER' ? { postedAt: new Date(draft.time).toISOString() } : {}),
  };
}

/** The posting as one line, shown with a conflicting entry. */
export function postingSummary(draft: PostingDraft): string {
  return [draft.location, draft.reference, draft.timeMode === 'EARLIER' ? draft.time : 'Displayed now']
    .filter(Boolean)
    .join(' · ');
}

export function formatPublicationDate(value: string | null): string {
  return value ? new Date(value).toLocaleString(undefined, { timeZoneName: 'short' }) : '—';
}
