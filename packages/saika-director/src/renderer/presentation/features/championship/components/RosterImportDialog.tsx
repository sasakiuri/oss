// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';
import type { RosterReviewRow } from '@/shared/ipc/contracts';
import { Button } from '../../shared/common/Button';
import { Modal } from '../../shared/common/Modal';
import { type RosterEncoding, useRosterImportDialog } from '../useRosterImportDialog';

interface Props {
  eventId: string;
  onClose: () => void;
  onReload: () => Promise<void>;
}

function RosterChanges({ rows }: { rows: RosterReviewRow[] }) {
  return (
    <table className="w-full text-left text-sm">
      <thead>
        <tr>
          <th>External row ID</th>
          <th>Athlete</th>
          <th>Action</th>
          <th>Changes</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.externalRowId} className="border-t border-vscode-border align-top">
            <td>{row.externalRowId}</td>
            <td>{row.playerName}</td>
            <td>{row.action}</td>
            <td>
              {row.changes.map((change) => (
                <p key={change.field}>
                  {change.field} · {change.before ?? '—'} → {change.after ?? '—'}
                </p>
              ))}
              {row.action === 'LINK' && <p>Link to {row.participantId}</p>}
              {row.candidates.length > 0 && (
                <div>
                  <p>
                    Possible existing entries. Check the IDs before applying. To link an entry with no external row ID,
                    put its participant ID in the participantId column and preview again.
                  </p>
                  <ul>
                    {row.candidates.map((p) => (
                      <li key={p.id}>
                        {p.playerName} · {p.affiliation} · Participant ID {p.id} · External row ID{' '}
                        {p.externalRowId ?? '—'}
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export function RosterImportDialog({ eventId, onClose, onReload }: Props) {
  const [file, setFile] = useState<File | null>(null);
  const [encoding, setEncoding] = useState<RosterEncoding>('auto');
  const { pending, review, history, message, error, clearReview, ...commands } = useRosterImportDialog(
    eventId,
    onReload,
  );
  return (
    <Modal
      isOpen
      title="Import roster CSV"
      size="xl"
      onClose={() => {
        if (!pending) onClose();
      }}
    >
      <div className="space-y-3">
        <p>
          Use externalRowId and playerName as column headings. Reuse each external row ID for the same entry in this
          event.
        </p>
        <label className="block">
          Roster file{' '}
          <input
            type="file"
            accept=".csv,text/csv"
            disabled={pending}
            onChange={(e) => {
              setFile(e.target.files?.[0] ?? null);
              clearReview();
            }}
          />
        </label>
        <label className="block">
          File encoding{' '}
          <select
            className="bg-vscode-input"
            disabled={pending}
            value={encoding}
            onChange={(e) => {
              setEncoding(e.target.value === 'shift_jis' ? 'shift_jis' : 'auto');
              clearReview();
            }}
          >
            <option value="auto">UTF-8 or Unicode BOM</option>
            <option value="shift_jis">Shift JIS</option>
          </select>
        </label>
        <div className="flex gap-2">
          <Button disabled={!file || pending} onClick={() => void commands.preview(file, encoding)}>
            Preview CSV
          </Button>
          <Button variant="secondary" disabled={pending} onClick={() => void commands.showHistory()}>
            Show import history
          </Button>
        </div>
        {error && <p role="alert">{error}</p>}
        {message && <p role="status">{message}</p>}
        {review && (
          <div className="space-y-2">
            <RosterChanges rows={review.preview.rows} />
            {review.preview.rows.some((row) => row.action !== 'UNCHANGED') ? (
              <Button disabled={pending} onClick={() => void commands.apply()}>
                Apply reviewed rows
              </Button>
            ) : (
              <p>No roster changes.</p>
            )}
          </div>
        )}
        {history && (
          <section>
            <h3>Import history</h3>
            {!history.imports.length && <p>No saved imports.</p>}
            {history.imports.map((batch, index) => (
              <details key={batch.recordedAt + '-' + index}>
                <summary>
                  {batch.recordedAt} · {batch.rows.length} changed
                </summary>
                <RosterChanges rows={batch.rows} />
              </details>
            ))}
          </section>
        )}
      </div>
    </Modal>
  );
}
