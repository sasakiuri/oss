import type { EstBackupSourceDto } from '@/shared/ipc/contracts';

import { Button } from '../shared/common/Button';

import { useEstBackupSources } from './useEstBackupSources';

export function EstBackupSourcesPanel({
  eventId,
  generation,
  onSelected,
}: {
  eventId: string;
  generation: number;
  onSelected: (source: EstBackupSourceDto) => void;
}) {
  const { sources, error, busy, commands } = useEstBackupSources(eventId, generation, onSelected);
  return (
    <section aria-label="Retained backup sources" className="space-y-2 border-t border-vscode-border pt-3 text-xs">
      <div className="flex items-center justify-between">
        <h4>Retained source files</h4>
        <Button size="sm" variant="secondary" onClick={commands.refresh}>
          Refresh sources
        </Button>
      </div>
      <p className="text-vscode-text-muted">
        Sources can be printed before results are available. Reusing a source preserves its original records and file
        identity.
      </p>
      {error && (
        <p role="alert" className="text-vscode-error">
          {error}
        </p>
      )}
      {sources.map((source) => (
        <div key={source.id} className="space-y-1 border-l border-vscode-border pl-2">
          <p>
            {source.fileName} · {source.recordCount} records · {new Date(source.importedAt).toLocaleString()}
          </p>
          <div className="flex gap-2">
            <Button size="sm" variant="secondary" disabled={busy} onClick={() => void commands.select(source.id)}>
              Use source records
            </Button>
            <Button size="sm" variant="secondary" onClick={() => void commands.print(source.id)}>
              Print source
            </Button>
          </div>
        </div>
      ))}
      {!sources.length && <p>No retained sources for this event.</p>}
    </section>
  );
}
