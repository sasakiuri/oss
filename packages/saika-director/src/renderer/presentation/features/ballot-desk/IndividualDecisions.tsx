// SPDX-License-Identifier: MIT
import { useRef, useState } from 'react';
import { ballotDeskService } from '@/renderer/services';
import { errorMessage, unwrap, unwrapData } from '@/renderer/services/serviceError';
import type { BallotSession, IndividualDetail, IndividualIssue } from '@/shared/ipc/contracts/ballotDesk.contract';
import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';
import { blockInputClass } from '../shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { HearingRecord } from './HearingRecord';

const unavailable = {
  CASE_STALE: 'The case has changed. Review a new proposal.',
  CASE_DECIDED: 'The case already has a decision.',
  READ_ONLY: 'Read-only session.',
  CONFLICT_REVIEW_REQUIRED: 'An independent conflict review is pending.',
  MANDATE_REQUIRED: 'A current individual deciding appointment is required.',
  OWNER_UNAVAILABLE: 'The owner of the affected record has changed.',
  CONSULTATION_LIMIT: 'The advice exceeds the number of consultations a decision can reference. Review the proposal.',
  CONSULTATION_REQUIRED: 'Required consultation is pending.',
};

export function IndividualDecisions({ session }: { session: BallotSession }) {
  const [page, setPage] = useState<{ items: string[]; next: string | null } | null>(null);
  const [detail, setDetail] = useState<IndividualDetail | null>(null);
  const [appointmentId, setAppointmentId] = useState('');
  const [pending, setPending] = useState<IndividualIssue | null>(null);
  const [issued, setIssued] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  async function run(action: () => Promise<void>) {
    if (lock.current) return;
    lock.current = true;
    setBusy(true);
    setError('');
    try {
      await action();
    } catch (err) {
      setError(errorMessage(err, 'The individual review is unavailable.'));
    } finally {
      lock.current = false;
      setBusy(false);
    }
  }
  async function list(after: string | null) {
    const result = unwrap(await ballotDeskService.individualProposals({ context: session.context, after }));
    setPage((old) => ({ items: after ? [...(old?.items ?? []), ...result.items] : result.items, next: result.next }));
    setDetail(null);
    setPending(null);
    setIssued('');
  }
  async function open(proposalId: string) {
    setDetail(null);
    setPending(null);
    setIssued('');
    const value = unwrap(await ballotDeskService.individualReview({ context: session.context, proposalId }));
    setDetail(value);
    setAppointmentId(value.review.appointments.length === 1 ? value.review.appointments[0]!.appointmentId : '');
  }
  function prepare({ review, proposal }: IndividualDetail) {
    const app = review.appointments.find((a) => a.appointmentId === appointmentId);
    if (!app || review.state !== 'READY') return;
    setPending({
      context: session.context,
      commandId: crypto.randomUUID(),
      expiresAt: new Date(Date.now() + 60000).toISOString(),
      caseId: review.caseId,
      proposalId: review.proposalId,
      proposalDigest: review.proposalDigest,
      expectedCaseRevision: proposal.expectedCaseRevision,
      policyId: review.policyId,
      policyRevision: review.policyRevision,
      appointmentId,
      generation: app.generation,
      consultationIds: review.consultationIds,
    });
  }
  return (
    <section className="space-y-3 border-t border-vscode-border pt-4" aria-label="Individual decisions">
      <Button variant="secondary" disabled={busy} onClick={() => void run(() => list(null))}>
        {page ? 'Refresh individual proposals' : 'Review individual decisions'}
      </Button>
      {error && <InlineError role="alert">{error}</InlineError>}
      {page && (
        <div className="space-y-2">
          {!page.items.length && <p>No individual proposals are visible for this account.</p>}
          {page.items.map((id) => (
            <Button key={id} size="sm" variant="secondary" disabled={busy} onClick={() => void run(() => open(id))}>
              Review proposal {id}
            </Button>
          ))}
          {page.next && (
            <Button disabled={busy} onClick={() => void run(() => list(page.next))}>
              More individual proposals
            </Button>
          )}
        </div>
      )}
      {detail && (
        <>
          <HearingRecord detail={detail} />
          <p>
            Decision policy {detail.review.policyId} · Revision {detail.review.policyRevision}
          </p>
          {detail.advice.map((a) => (
            <p key={a.consultationId}>
              Consultation · {a.consultedRole} · {a.consultedPersonId} · {a.response}
            </p>
          ))}
          {detail.review.missingConsultationRoles.length > 0 && (
            <p>Awaiting advice from {detail.review.missingConsultationRoles.join(', ')}</p>
          )}
          {issued ? (
            <p role="status">Issued decision {issued}</p>
          ) : detail.review.state !== 'READY' ? (
            <p>{unavailable[detail.review.state]}</p>
          ) : (
            session.mode === 'ACTIVE' && (
              <fieldset disabled={busy} className="space-y-2">
                <Field label="Deciding appointment">
                  <select
                    className={blockInputClass}
                    value={appointmentId}
                    disabled={!!pending}
                    onChange={(e) => setAppointmentId(e.target.value)}
                  >
                    <option value="">Select an appointment</option>
                    {detail.review.appointments.map((app) => (
                      <option key={app.appointmentId} value={app.appointmentId}>
                        {app.role} · {app.appointmentId} · Generation {app.generation}
                      </option>
                    ))}
                  </select>
                </Field>
                {pending ? (
                  <>
                    <p>
                      Issue this referral to{' '}
                      {detail.proposal.effects.map((e) => e.payload.externalAuthorityName).join(', ')} under your own
                      appointment?
                    </p>
                    <Button
                      onClick={() =>
                        void run(async () => {
                          const result = unwrapData(
                            await ballotDeskService.issueIndividual(pending),
                            'Decision acknowledgement missing.',
                          );
                          setIssued(result);
                          setPending(null);
                        })
                      }
                    >
                      Confirm individual decision
                    </Button>
                    <Button variant="secondary" onClick={() => setPending(null)}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button disabled={!appointmentId} onClick={() => prepare(detail)}>
                    Issue individual decision
                  </Button>
                )}
              </fieldset>
            )
          )}
        </>
      )}
    </section>
  );
}
