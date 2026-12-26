// SPDX-License-Identifier: Apache-2.0
import type { ResultPublicationStatusDto } from '@/shared/ipc/contracts';

import type { ResultPublicationEntry } from '../domain/ResultPublicationEntry';
import type { ResultPublicationView } from './ResultPublicationService';

export function toResultPublicationStatusDto(view: ResultPublicationView): ResultPublicationStatusDto {
  const posting = view.history.find(
    (entry) => entry.id === view.preliminaryId && entry.type === 'PRELIMINARY_PUBLISHED',
  );
  return {
    ...toPublicationSummary(view),
    currentRows: view.currentRows,
    publishedRows: posting?.type === 'PRELIMINARY_PUBLISHED' ? (posting.rows ?? null) : null,
    history: view.history.map(toEntryDto),
  };
}

export function toPublicationSummary(view: ResultPublicationView) {
  return {
    eventId: view.eventId,
    resultScope: view.resultScope,
    status: view.status,
    publicationRevision: String(view.history.length),
    preliminaryId: view.preliminaryId,
    publicationSnapshotRevision: view.publicationSnapshotRevision,
    currentSnapshotRevision: view.currentSnapshotRevision,
    publicationCurrent: view.publicationCurrent,
    ...(view.referenceOnly && { referenceOnly: view.referenceOnly }),
    postedAt: view.postedAt?.toISOString() ?? null,
    protestEndsAt: view.protestEndsAt?.toISOString() ?? null,
    openProtestReferences: [...view.openProtestReferences],
    officialPublishedAt: view.officialPublishedAt?.toISOString() ?? null,
    approvalId: view.approvalId,
    canRegisterProtest: view.canRegisterProtest,
    canPublishOfficial: view.canPublishOfficial,
    issues: [...view.issues],
  };
}

function toEntryDto(entry: ResultPublicationEntry): ResultPublicationStatusDto['history'][number] {
  const base = {
    id: entry.id,
    eventId: entry.eventId,
    resultScope: entry.resultScope,
    preliminaryId: entry.preliminaryId,
    recordedAt: entry.recordedAt.toISOString(),
  };
  switch (entry.type) {
    case 'PRELIMINARY_PUBLISHED':
      return {
        ...base,
        type: entry.type,
        snapshotRevision: entry.snapshotRevision,
        postingLocation: entry.postingLocation,
        postingReference: entry.postingReference,
        postedAt: entry.postedAt.toISOString(),
        protestEndsAt: entry.protestEndsAt?.toISOString() ?? null,
        officialName: entry.officialName,
      };
    case 'DEADLINE_RULING_RECORDED':
      return { ...entry, ...base, protestEndsAt: entry.protestEndsAt.toISOString() };
    case 'PROTEST_REGISTERED':
      return { ...base, type: entry.type, protestReference: entry.protestReference };
    case 'PROTEST_RESOLVED':
      return {
        ...base,
        type: entry.type,
        protestReference: entry.protestReference,
        resolution: entry.resolution,
        officialName: entry.officialName,
      };
    case 'OFFICIAL_PUBLISHED':
      return {
        ...base,
        type: entry.type,
        snapshotRevision: entry.snapshotRevision,
        approvalId: entry.approvalId,
        officialName: entry.officialName,
      };
  }
}
