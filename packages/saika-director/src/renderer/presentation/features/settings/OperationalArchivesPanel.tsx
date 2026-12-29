import { ArchiveRestore, DatabaseBackup, FileCheck2 } from 'lucide-react';

import { Button } from '../shared/common/Button';

import { useOperationalArchives } from './useOperationalArchives';

export function OperationalArchivesPanel() {
  const { busy, candidate, pending, checkingPending, restoreConfirmed, setRestoreConfirmed, commands } =
    useOperationalArchives();

  return (
    <section aria-labelledby="operational-archives-heading" className="mt-6 border-t border-vscode-border">
      <div className="border-b border-vscode-border py-3">
        <h3
          id="operational-archives-heading"
          className="flex items-center gap-2 text-sm font-semibold text-vscode-text"
        >
          <DatabaseBackup size={15} aria-hidden="true" /> Operational archives
        </h3>
      </div>

      <div className="grid gap-4 border-b border-vscode-border py-4 md:grid-cols-[15rem_minmax(0,1fr)]">
        <div>
          <h4 className="text-[13px] font-medium text-vscode-text">Database backup</h4>
          <p className="mt-1 text-xs leading-5 text-vscode-text-muted">
            Creates a consistent SQLite backup, then verifies its integrity and SHA-256 digest.
          </p>
        </div>
        <div className="max-w-xl">
          <Button size="sm" disabled={busy} onClick={() => void commands.createBackup()}>
            <DatabaseBackup size={14} aria-hidden="true" /> Create verified backup
          </Button>
        </div>
      </div>

      <div className="grid gap-4 border-b border-vscode-border py-4 md:grid-cols-[15rem_minmax(0,1fr)]">
        <div>
          <h4 className="text-[13px] font-medium text-vscode-text">Restore</h4>
          <p className="mt-1 text-xs leading-5 text-vscode-text-muted">
            A candidate is inspected before it can be staged. The current database is retained as a recovery copy.
          </p>
        </div>
        <div className="max-w-xl space-y-3">
          {pending === undefined ? (
            checkingPending ? (
              <p role="status" className="text-xs text-vscode-text-muted">
                Checking for a pending restore…
              </p>
            ) : (
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void commands.checkPending()}>
                Retry pending restore check
              </Button>
            )
          ) : pending ? (
            <div className="rounded-[3px] border border-vscode-warning p-3 text-xs text-vscode-text">
              <p className="font-medium">Restore pending for the next Director restart</p>
              <p className="mt-1 text-vscode-text-muted">
                {pending.sourceFileName} · schema {pending.schemaVersion} · {shortHash(pending.stagedSha256)}
              </p>
              <Button
                className="mt-3"
                size="sm"
                variant="secondary"
                disabled={busy}
                onClick={() => void commands.cancelRestore()}
              >
                Cancel pending restore
              </Button>
            </div>
          ) : (
            <>
              <Button size="sm" variant="secondary" disabled={busy} onClick={() => void commands.inspectRestore()}>
                <FileCheck2 size={14} aria-hidden="true" /> Inspect restore candidate
              </Button>
              {candidate && (
                <div className="rounded-[3px] border border-vscode-border p-3 text-xs">
                  <p className="font-medium text-vscode-text">{candidate.inspection.fileName}</p>
                  <p className="mt-1 text-vscode-text-muted">
                    {formatBytes(candidate.inspection.sizeBytes)} · schema {candidate.inspection.schemaVersion} ·{' '}
                    {candidate.inspection.championshipCount} championship(s) · {shortHash(candidate.inspection.sha256)}
                  </p>
                  {candidate.compatibilityIssues.map((issue) => (
                    <p key={issue} className="mt-1 text-vscode-error">
                      {issue}
                    </p>
                  ))}
                  {candidate.compatible && (
                    <>
                      <label className="mt-3 flex items-start gap-2 text-vscode-text">
                        <input
                          type="checkbox"
                          className="mt-0.5"
                          checked={restoreConfirmed}
                          onChange={(event) => setRestoreConfirmed(event.target.checked)}
                        />
                        I understand that the selected backup will replace the active database after restart.
                      </label>
                      <Button
                        className="mt-3"
                        size="sm"
                        disabled={busy || !restoreConfirmed}
                        onClick={() => void commands.scheduleRestore()}
                      >
                        <ArchiveRestore size={14} aria-hidden="true" /> Stage restore
                      </Button>
                    </>
                  )}
                </div>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}

function shortHash(value: string): string {
  return `SHA-256 ${value.slice(0, 12)}…`;
}

function formatBytes(value: number): string {
  if (value < 1024) return `${value} B`;
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KiB`;
  return `${(value / (1024 * 1024)).toFixed(1)} MiB`;
}
