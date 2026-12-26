// SPDX-License-Identifier: Apache-2.0
import { History } from 'lucide-react';

import type { ResultPublicationStatusDto } from '@/shared/ipc/contracts/resultPublication.contract';

import { Button } from '../shared/common/Button';
import { journalUnchanged, type PublicationConflict } from './publicationConflict';
import { formatPublicationDate as formatDate } from './publicationPresentation';

/**
 * The append-only publication journal. During a conflict it marks the first entry added since the operator's review
 * and offers to continue with the shown journal once it differs from the reviewed one.
 */
export function PublicationHistory({
  status,
  conflict,
  busy,
  onAcceptJournal,
}: {
  status: ResultPublicationStatusDto;
  conflict: PublicationConflict | null;
  busy: boolean;
  onAcceptJournal: () => void;
}) {
  return (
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
                  {entry.type === 'OFFICIAL_PUBLISHED' && ` · ${entry.officialName} · Approval ${entry.approvalId}`}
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
      {conflict && !journalUnchanged(conflict, status) && (
        <Button size="sm" disabled={busy} onClick={onAcceptJournal}>
          Use reviewed journal
        </Button>
      )}
    </section>
  );
}
