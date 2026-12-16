// SPDX-License-Identifier: MIT
import { useState } from 'react';
import { adjudicationCasesService } from '@/renderer/services';
import { unwrap, errorMessage } from '@/renderer/services/serviceError';
import type {
  FiledRosterRequest,
  TeamRosterBasis,
  TeamRosterTarget,
} from '@/shared/ipc/contracts/teamRosterRequest.schema';

/**
 * Owns a team roster change request of one team: the reviewed roster, the request identity, which a new request after
 * a filed one renews, the filed request, and the review and file commands with one pending state. A filing waits for
 * a reviewed roster and for no request to be pending.
 */
export function useTeamRosterRequestForm({ eventId, teamId }: TeamRosterTarget) {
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
  /** Files the request with the values entered in `data` against the reviewed roster. */
  async function file(data: FormData) {
    if (!preview || pending) return;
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
  /** Reviews the roster for a request; after a filed request, for a new one. */
  function startReview() {
    if (saved) {
      setSaved(null);
      setId(crypto.randomUUID());
    }
    void review();
  }
  /** Discards the reviewed roster and the error. */
  function cancel() {
    setPreview(null);
    setError(null);
  }
  return { preview, pending, error, saved, review, file, startReview, cancel };
}
