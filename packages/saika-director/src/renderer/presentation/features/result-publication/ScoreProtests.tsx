// SPDX-License-Identifier: Apache-2.0
import type { FormEvent } from 'react';

import type { ResultPublicationStatusDto } from '@/shared/ipc/contracts/resultPublication.contract';

import { Button } from '../shared/common/Button';
import { fullWidthInputClass } from '../shared/common/formClasses';

/** Registration of score protests while the window is open, and a resolution for each open protest. */
export function ScoreProtests({
  status,
  busy,
  officialName,
  protestReference,
  onProtestReferenceChange,
  onRegister,
  selectedProtest,
  onSelectProtest,
  resolution,
  onResolutionChange,
  onResolve,
}: {
  status: ResultPublicationStatusDto;
  busy: boolean;
  officialName: string;
  protestReference: string;
  onProtestReferenceChange: (reference: string) => void;
  onRegister: (event: FormEvent) => void;
  selectedProtest: string | null;
  onSelectProtest: (reference: string) => void;
  resolution: string;
  onResolutionChange: (resolution: string) => void;
  onResolve: () => void;
}) {
  return (
    <section className="space-y-3 border-t border-vscode-border pt-4">
      <h3 className="text-[13px] font-semibold text-vscode-text">Score protests</h3>
      {status.status === 'DEADLINE_REVIEW' && (
        <p className="text-xs text-vscode-text-muted">
          Record filings as received while the responsible authority reviews the deadline.
        </p>
      )}
      {status.canRegisterProtest ? (
        <form className="flex gap-2" onSubmit={onRegister}>
          <input
            aria-label="Score protest reference"
            className={fullWidthInputClass}
            placeholder="Form P / protest reference"
            required
            value={protestReference}
            onChange={(event) => onProtestReferenceChange(event.target.value)}
          />
          <Button type="submit" size="sm" disabled={busy || !protestReference.trim()}>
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
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => onSelectProtest(reference)}>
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
                onChange={(event) => onResolutionChange(event.target.value)}
              />
              <Button size="sm" disabled={busy || !resolution.trim() || !officialName.trim()} onClick={onResolve}>
                Append resolution
              </Button>
            </div>
          )}
        </div>
      ))}
    </section>
  );
}
