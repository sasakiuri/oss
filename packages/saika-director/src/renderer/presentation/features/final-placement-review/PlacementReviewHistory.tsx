// SPDX-License-Identifier: Apache-2.0
import type { FinalPlacementReviewStatusDto } from '@/shared/ipc/contracts';

/** The append-only placement reviews and revocations of the event. */
export function PlacementReviewHistory({ history }: { history: FinalPlacementReviewStatusDto['reviewHistory'] }) {
  return (
    <section className="space-y-2 border-t border-vscode-border pt-4">
      <h3 className="text-[13px] font-semibold text-vscode-text">Review history</h3>
      {history.length === 0 && <p className="text-xs text-vscode-text-muted">No Final placement reviews.</p>}
      {history.map((entry) => (
        <div key={entry.id} className="rounded-[3px] border border-vscode-border bg-vscode-bg p-3 text-xs">
          <div className="flex justify-between gap-3">
            <span className={entry.current ? 'font-semibold text-vscode-success' : 'text-vscode-text'}>
              {entry.type === 'REVIEW' ? 'Placement review' : 'Revocation'}
            </span>
            <span className="text-vscode-text-muted">
              {entry.current ? 'Current' : entry.active ? 'Stale' : 'History'}
            </span>
          </div>
          <p className="mt-1 text-vscode-text">{entry.statement}</p>
          {entry.placingReturnId && (
            <p className="mt-1 text-vscode-text-muted">Supplementary return {entry.placingReturnId}</p>
          )}
          <p className="mt-1 text-vscode-text-muted">
            Rule {entry.ruleReference} · {entry.officialName} · {new Date(entry.recordedAt).toLocaleString()}
          </p>
        </div>
      ))}
    </section>
  );
}
