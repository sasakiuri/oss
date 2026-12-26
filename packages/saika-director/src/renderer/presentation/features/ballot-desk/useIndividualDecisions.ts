// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useAsyncAction } from '@/renderer/presentation/hooks/useAsyncAction';
import { ballotDeskService } from '@/renderer/services';
import { unwrap, unwrapData } from '@/renderer/services/serviceError';
import type { BallotSession, IndividualDetail, IndividualIssue } from '@/shared/ipc/contracts/ballotDesk.contract';

import { deskCommandIdentity } from '../shared/desk/deskCommand';
import { useCursorPages } from '../shared/desk/useCursorPages';

/**
 * The individual decisions of the ballot desk: the visible proposals, the reviewed proposal, the chosen deciding
 * appointment, the decision prepared for confirmation and the issued decision. Requests run one at a time and share
 * one error; a failure shows its message, or that the individual review is unavailable. The proposals stay unlisted
 * until the official first opens them.
 */
export function useIndividualDecisions(session: BallotSession) {
  const proposals = useCursorPages<string>((proposalId) => proposalId);
  const [detail, setDetail] = useState<IndividualDetail | null>(null);
  const [appointmentId, setAppointmentId] = useState('');
  const [pending, setPending] = useState<IndividualIssue | null>(null);
  const [issued, setIssued] = useState('');
  const { busy, error, run } = useAsyncAction({ exclusive: true, failure: 'The individual review is unavailable.' });
  async function list(after: string | null) {
    const result = unwrap(await ballotDeskService.individualProposals({ context: session.context, after }));
    if (after) proposals.showMore(result);
    else proposals.showFirst(result);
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
  function prepare({ review, proposal, filing }: IndividualDetail) {
    const app = review.appointments.find((a) => a.appointmentId === appointmentId);
    if (!app || review.state !== 'READY') return;
    setPending({
      context: session.context,
      ...deskCommandIdentity(),
      caseId: review.caseId,
      proposalId: review.proposalId,
      proposalDigest: review.proposalDigest,
      expectedCaseRevision: proposal.expectedCaseRevision,
      ...(filing.reconsideration && { expectedDecisionHeadId: filing.reconsideration.previousDecisionId }),
      policyId: review.policyId,
      policyRevision: review.policyRevision,
      appointmentId,
      generation: app.generation,
      consultationIds: review.consultationIds,
    });
  }

  return {
    proposals: { items: proposals.items, next: proposals.next },
    detail,
    appointmentId,
    pending,
    issued,
    busy,
    error,
    /** Lists the first page of proposals and forgets the reviewed proposal. */
    refreshProposals: () => run(() => list(null)),
    moreProposals: () => run(() => list(proposals.next)),
    openProposal: (proposalId: string) => run(() => open(proposalId)),
    chooseAppointment: setAppointmentId,
    /** Prepares the decision of the reviewed proposal under the chosen appointment, for the official to confirm. */
    prepareIssue: prepare,
    /** Issues the prepared decision and shows the decision it acknowledges. */
    confirmIssue: (issue: IndividualIssue) =>
      run(async () => {
        const result = unwrapData(await ballotDeskService.issueIndividual(issue), 'Decision acknowledgement missing.');
        setIssued(result);
        setPending(null);
      }),
    cancelIssue: () => setPending(null),
  };
}
