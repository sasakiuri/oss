// SPDX-License-Identifier: Apache-2.0
import type { PublicationRow, ResultPublicationStatusDto } from '@/shared/ipc/contracts/resultPublication.contract';

/**
 * The publication entry an operator recorded against a journal revision that another entry had already replaced.
 * It stays shown until the operator accepts the current journal.
 */
export interface PublicationConflict {
  /** The journal revision the operator reviewed. */
  readonly revision: string;
  /** How many journal entries the operator reviewed; the entries after them were added since. */
  readonly historyLength: number;
  /** The result list revision of the operator's entry. */
  readonly snapshot: string;
  readonly rows: PublicationRow[];
  readonly official: string;
  /** The posting summary of a preliminary posting; absent for an Official publication. */
  readonly posting?: string;
}

/** The operator's entry against the reviewed status, for the result list revision `snapshot`. */
export function reviewedEntry(
  status: ResultPublicationStatusDto,
  snapshot: string,
  official: string,
  posting?: string,
): PublicationConflict {
  return {
    revision: status.publicationRevision,
    historyLength: status.history.length,
    snapshot,
    official,
    rows: status.currentRows,
    posting,
  };
}

/** True while the shown journal is still the reviewed one: only a reload shows the competing entries. */
export function journalUnchanged(conflict: PublicationConflict, status: ResultPublicationStatusDto): boolean {
  return status.publicationRevision === conflict.revision;
}

/** True when the current result list differs from the operator's entry and from the published list. */
export function currentListChanged(conflict: PublicationConflict, status: ResultPublicationStatusDto): boolean {
  return (
    status.currentSnapshotRevision !== conflict.snapshot &&
    status.currentSnapshotRevision !== status.publicationSnapshotRevision
  );
}

/**
 * The status to show after a refresh at the score protest deadline. A timer may refresh deadline eligibility, but
 * only an operator can accept a new journal revision: the refreshed status replaces the shown one only when both
 * have the reviewed journal revision and the same result list revision.
 */
export function statusAfterDeadline(
  shown: ResultPublicationStatusDto | null,
  refreshed: ResultPublicationStatusDto,
  reviewedRevision: string,
): ResultPublicationStatusDto | null {
  return refreshed.publicationRevision === reviewedRevision &&
    shown?.publicationRevision === reviewedRevision &&
    shown.currentSnapshotRevision === refreshed.currentSnapshotRevision
    ? refreshed
    : shown;
}
