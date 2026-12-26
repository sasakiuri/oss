// SPDX-License-Identifier: Apache-2.0
import { fullWidthInputClass } from '../shared/common/formClasses';
import type { PostingDraft } from './publicationPresentation';

/** Where and when the shown result list revision was posted. */
export function PreliminaryPostingFields({
  snapshotRevision,
  posting,
  busy,
  onChange,
}: {
  snapshotRevision: string | null;
  posting: PostingDraft;
  busy: boolean;
  onChange: (change: Partial<PostingDraft>) => void;
}) {
  return (
    <fieldset className="space-y-3 border-t border-vscode-border pt-4" disabled={busy}>
      <legend className="text-[13px] font-semibold">Preliminary posting</legend>
      <p className="text-xs text-vscode-text-muted">
        Record when and where this revision was posted. A corrected posting requires a deadline review.
      </p>
      {snapshotRevision && <p className="break-all text-xs">Current result list revision · {snapshotRevision}</p>}
      <label className="block text-xs">
        Posting destination
        <input
          className={`${fullWidthInputClass} mt-1`}
          value={posting.location}
          maxLength={300}
          onChange={(event) => onChange({ location: event.target.value })}
        />
      </label>
      <label className="block text-xs">
        Posting time
        <select
          className={`${fullWidthInputClass} mt-1`}
          value={posting.timeMode}
          onChange={(event) => onChange({ timeMode: event.target.value })}
        >
          <option value="NOW">Displayed now</option>
          <option value="EARLIER">Record an earlier posting</option>
        </select>
      </label>
      {posting.timeMode === 'EARLIER' && (
        <label className="block text-xs">
          Actual posting time (local)
          <input
            className={`${fullWidthInputClass} mt-1`}
            type="datetime-local"
            step="1"
            value={posting.time}
            onChange={(event) => onChange({ time: event.target.value })}
          />
        </label>
      )}
      <label className="block text-xs">
        Posting reference (optional)
        <input
          className={`${fullWidthInputClass} mt-1`}
          value={posting.reference}
          maxLength={1000}
          onChange={(event) => onChange({ reference: event.target.value })}
        />
      </label>
    </fieldset>
  );
}
