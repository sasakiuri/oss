// SPDX-License-Identifier: Apache-2.0
import { TriangleAlert } from 'lucide-react';

import type { ResultPublicationStatusDto } from '@/shared/ipc/contracts/resultPublication.contract';

import { formatPublicationDate } from './publicationPresentation';

/** The publication state, the posting and deadline times, and a warning when the publication is no longer current. */
export function PublicationStatusSummary({ status }: { status: ResultPublicationStatusDto }) {
  return (
    <>
      <section className="grid gap-3 sm:grid-cols-3">
        <Summary label="Status" value={status.status.replaceAll('_', ' ')} />
        <Summary label="Preliminary posted" value={formatPublicationDate(status.postedAt)} />
        <Summary
          label="Score protest ends"
          value={status.status === 'DEADLINE_REVIEW' ? 'Under review' : formatPublicationDate(status.protestEndsAt)}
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
    </>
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
