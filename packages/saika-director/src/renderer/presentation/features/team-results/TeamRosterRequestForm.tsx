// SPDX-License-Identifier: MIT
import { useState, type FormEvent } from 'react';
import { adjudicationCasesService } from '@/renderer/services';
import { unwrap, errorMessage } from '@/renderer/services/serviceError';
import type {
  FiledRosterRequest,
  TeamRosterBasis,
  TeamRosterTarget,
} from '@/shared/ipc/contracts/teamRosterRequest.schema';
import { TeamRosterRequestEvidence } from '../adjudication-cases/TeamRosterRequestEvidence';
import { Button } from '../shared/common/Button';
import { InlineError } from '../shared/common/InlineError';
import { paddedInputClass } from '../shared/common/formClasses';

export function TeamRosterRequestForm({ eventId, teamId }: TeamRosterTarget) {
  const [preview, setPreview] = useState<{ basis: TeamRosterBasis; digest: string } | null>(null);
  const [id, setId] = useState(() => crypto.randomUUID());
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<FiledRosterRequest | null>(null);

  async function review() {
    setPending(true);
    setError(null);
    try {
      const next = unwrap(await adjudicationCasesService.previewRosterRequest({ eventId, teamId }));
      setPreview(next);
    } catch (e) {
      setError(errorMessage(e, 'Could not review the team roster'));
    } finally {
      setPending(false);
    }
  }
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!preview || pending) return;
    const data = new FormData(event.currentTarget);
    const value = (name: string) => String(data.get(name) ?? '').trim();
    setPending(true);
    setError(null);
    try {
      const result = unwrap(
        await adjudicationCasesService.fileRosterRequest({
          id,
          eventId,
          teamId,
          expectedDigest: preview.digest,
          applicant: value('applicant'),
          receivedBy: value('receivedBy'),
          receivedAt: new Date(value('receivedAt')).toISOString(),
          reason: value('reason'),
          deadlineAt: value('deadlineAt') ? new Date(value('deadlineAt')).toISOString() : null,
          ruleReference: value('ruleReference') || null,
          authorityReference: value('authorityReference') || null,
        }),
      );
      setSaved(result);
      setPreview(null);
    } catch (e) {
      setError(errorMessage(e, 'Could not file the team roster request'));
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="mt-2 space-y-2">
      {saved && (
        <p role="status" className="break-all">
          Filed in Adjudication Cases · {saved.request.id}
        </p>
      )}
      {!preview && (
        <Button
          size="sm"
          variant="secondary"
          disabled={pending}
          onClick={() => {
            if (saved) {
              setSaved(null);
              setId(crypto.randomUUID());
            }
            void review();
          }}
        >
          Review roster change
        </Button>
      )}
      {preview && (
        <form onSubmit={submit} aria-label="Team roster change request" className="space-y-2">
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
          <Button
            variant="secondary"
            disabled={pending}
            onClick={() => {
              setPreview(null);
              setError(null);
            }}
          >
            Cancel
          </Button>
        </form>
      )}
      {error && <InlineError>{error}</InlineError>}
    </div>
  );
}
