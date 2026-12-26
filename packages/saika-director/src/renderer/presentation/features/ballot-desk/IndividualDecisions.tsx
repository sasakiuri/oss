// SPDX-License-Identifier: Apache-2.0
import type { BallotSession } from '@/shared/ipc/contracts/ballotDesk.contract';
import { Button } from '../shared/common/Button';
import { Field } from '../shared/common/Field';
import { blockInputClass } from '../shared/common/formClasses';
import { InlineError } from '../shared/common/InlineError';
import { HearingRecord } from './HearingRecord';
import { useIndividualDecisions } from './useIndividualDecisions';

const unavailable = {
  CASE_STALE: 'Review a new proposal with current case details, findings, reasoning and rule references.',
  CASE_DECIDED: 'The case already has a decision.',
  READ_ONLY: 'Read-only session.',
  CONFLICT_REVIEW_REQUIRED: 'An independent conflict review is pending.',
  MANDATE_REQUIRED: 'A current individual deciding appointment is required.',
  OWNER_UNAVAILABLE: 'The owner of the affected record has changed.',
  CONSULTATION_LIMIT: 'The advice exceeds the number of consultations a decision can reference. Review the proposal.',
  CONSULTATION_REQUIRED: 'Required consultation is pending.',
};

export function IndividualDecisions({ session }: { session: BallotSession }) {
  const desk = useIndividualDecisions(session);
  // Null until the official first opens the individual proposals.
  const { proposals, detail, appointmentId, pending, issued, busy, error } = desk;
  return (
    <section className="space-y-3 border-t border-vscode-border pt-4" aria-label="Individual decisions">
      <Button variant="secondary" disabled={busy} onClick={() => void desk.refreshProposals()}>
        {proposals.items ? 'Refresh individual proposals' : 'Review individual decisions'}
      </Button>
      {error && <InlineError role="alert">{error}</InlineError>}
      {proposals.items && (
        <div className="space-y-2">
          {!proposals.items.length && <p>No individual proposals are visible for this account.</p>}
          {proposals.items.map((id) => (
            <Button key={id} size="sm" variant="secondary" disabled={busy} onClick={() => void desk.openProposal(id)}>
              Review proposal {id}
            </Button>
          ))}
          {proposals.next && (
            <Button disabled={busy} onClick={() => void desk.moreProposals()}>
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
                    onChange={(e) => desk.chooseAppointment(e.target.value)}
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
                    <p>Issue the displayed decision under your own appointment?</p>
                    <Button onClick={() => void desk.confirmIssue(pending)}>Confirm individual decision</Button>
                    <Button variant="secondary" onClick={desk.cancelIssue}>
                      Cancel
                    </Button>
                  </>
                ) : (
                  <Button disabled={!appointmentId} onClick={() => desk.prepareIssue(detail)}>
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
