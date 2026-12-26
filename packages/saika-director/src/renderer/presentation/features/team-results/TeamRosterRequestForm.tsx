// SPDX-License-Identifier: Apache-2.0
import type { TeamRosterTarget } from '@/shared/ipc/contracts/teamRosterRequest.schema';
import { TeamRosterRequestEvidence } from '../shared/cases/TeamRosterRequestEvidence';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';
import { paddedInputClass } from '../shared/common/formClasses';
import { useTeamRosterRequestForm } from './useTeamRosterRequestForm';

export function TeamRosterRequestForm({ eventId, teamId }: TeamRosterTarget) {
  const { preview, pending, error, saved, review, file, startReview, cancel } = useTeamRosterRequestForm({
    eventId,
    teamId,
  });
  return (
    <div className="mt-2 space-y-2">
      {saved && (
        <p role="status" className="break-all">
          Filed in Adjudication Cases · {saved.request.id}
        </p>
      )}
      {!preview && (
        <Button size="sm" variant="secondary" disabled={pending} onClick={startReview}>
          Review roster change
        </Button>
      )}
      {preview && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void file(new FormData(event.currentTarget));
          }}
          aria-label="Team roster change request"
          className="space-y-2"
        >
          <TeamRosterRequestEvidence basis={preview.basis} />
          {(
            [
              ['applicant', 'Applicant', 'text', true],
              ['receivedBy', 'Received by', 'text', true],
              ['receivedAt', 'Received at (local time)', 'datetime-local', true],
              ['reason', 'Requested change and reason', 'text', true],
              ['deadlineAt', 'Applicable deadline (local time)', 'datetime-local', false],
              ['ruleReference', 'Adopted rule reference', 'text', false],
              ['authorityReference', 'Authority reference', 'text', false],
            ] as const
          ).map(([name, label, type, required]) => (
            <label key={name} className="block">
              {label}
              <input name={name} type={type} required={required} className={paddedInputClass} />
            </label>
          ))}
          <Button type="submit" disabled={pending}>
            File request for review
          </Button>
          <Button variant="secondary" disabled={pending} onClick={() => void review()}>
            Refresh roster
          </Button>
          <Button variant="secondary" disabled={pending} onClick={cancel}>
            Cancel
          </Button>
        </form>
      )}
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}
