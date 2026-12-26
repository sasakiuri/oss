// SPDX-License-Identifier: Apache-2.0
import type { ResultPublicationStatusDto } from '@/shared/ipc/contracts/resultPublication.contract';

import { Button } from '../shared/common/Button';
import { currentListChanged, journalUnchanged, type PublicationConflict } from './publicationConflict';
import { PublicationRowChanges } from './PublicationRowChanges';

/**
 * The operator's entry next to the competing journal. While the reviewed journal is still shown, the operator reloads
 * it; afterwards the row changes against the published list are shown.
 */
export function PublicationConflictReview({
  conflict,
  status,
  busy,
  onReload,
}: {
  conflict: PublicationConflict;
  status: ResultPublicationStatusDto;
  busy: boolean;
  onReload: () => void;
}) {
  return (
    <section aria-label="Publication conflict" className="space-y-2 border-l-2 border-vscode-warning pl-3 text-xs">
      <h3 className="font-semibold">Review competing publication entries</h3>
      <p>
        Reviewed journal revision {conflict.revision} · Current revision {status.publicationRevision}
      </p>
      <p className="break-all">
        Your {conflict.posting ? 'preliminary posting' : 'official publication'} · {conflict.official} ·{' '}
        {conflict.snapshot}
        {conflict.posting && ` · ${conflict.posting}`}
      </p>
      {journalUnchanged(conflict, status) ? (
        <Button size="sm" disabled={busy} onClick={onReload}>
          Reload journal
        </Button>
      ) : (
        <>
          <PublicationRowChanges draft={conflict.rows} published={status.publishedRows} />
          {currentListChanged(conflict, status) && (
            <PublicationRowChanges draft={status.currentRows} published={status.publishedRows} current />
          )}
        </>
      )}
    </section>
  );
}
