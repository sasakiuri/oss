// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { BallotDeskPanel } from '@/renderer/presentation/features/ballot-desk/BallotDeskPanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';

import {
  ballotDeskContract,
  type BallotHearing,
  type BallotSession,
  type IndividualDetail,
} from '@/shared/ipc/contracts/ballotDesk.contract';
import { procedureView, type ProcedureView } from '@/shared/ipc/contracts/caseProcedure.schema';
import { receipt } from '../receipt-desk/fixtures';
import { ballotDeskService } from '@/renderer/services';
import { ok, fail } from '../../../../../helpers/renderer/serviceResponses';
import { context, pins, viewer, hearing, detail, connectResponse, hearingResponse } from './fixtures';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const service = vi.mocked(ballotDeskService);

const originalRuling = crypto.randomUUID(),
  originalCase = crypto.randomUUID(),
  reviewedScope = 'sha256:' + 'a'.repeat(64);
const previousVote = crypto.randomUUID(),
  newVote = crypto.randomUUID(),
  privateVote = crypto.randomUUID();
const fixedCut = crypto.randomUUID(),
  fixedBallot = crypto.randomUUID();
/** The window's operator access status as main reports it, signed in as `actorId` or signed out. */
const operatorStatus = (actorId: string | null, enabled = true) => ({
  enabled,
  setupRequired: false,
  actor: actorId
    ? { id: actorId, name: 'Jury member', permissions: ['OFFICIATE' as const], officialRoles: [], disabled: false }
    : null,
  expiresAt: actorId ? '2026-12-16T10:30:00.000Z' : null,
});
const OPERATOR_A = '00000000-0000-4000-8000-00000000000a';
const OPERATOR_B = '00000000-0000-4000-8000-00000000000b';
async function open(view = viewer, mode: BallotSession['mode'] = 'ACTIVE', selected: BallotHearing = detail(view)) {
  service.connect.mockResolvedValue(connectResponse(mode));
  service.list.mockResolvedValue(ok({ items: [hearing()], next: null }));
  service.get.mockResolvedValue(hearingResponse(selected));
  render(<BallotDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to ballot desk' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open hearing ' + pins.proposalId }));
  await screen.findByText('Reasoning · Reasoning');
}
beforeEach(() => {
  vi.resetAllMocks();
  useOperatorSessionStore.setState({ status: operatorStatus(OPERATOR_A), actorGeneration: 0 });
});
it('shows the upcoming desk connection expiry to the assigned official', async () => {
  await open();
  const warning = await screen.findByText(/This desk connection expires at/);
  expect(warning.querySelector('time')?.dateTime).toMatch(/^\d{4}-/);
});

it('shows each public field to the voting official before approval', async () => {
  const base = detail();
  const publicExtract = {
    reference: 'Bulletin 12',
    outcome: 'Request referred',
    reasons: 'The local office lacks jurisdiction.',
    reviewInstructions: 'Write to the appeal office.',
  };
  await open(viewer, 'ACTIVE', { ...base, proposal: { ...base.proposal, publicExtract } });
  const publicText = screen.getByRole('region', { name: 'Public decision extract' });
  for (const value of Object.values(publicExtract)) expect(publicText.textContent).toContain(value);
  expect(publicText.textContent).not.toContain(base.proposal.findings);
});

it('identifies the original ruling, its case revision and the permitted scope before a reconsideration vote', async () => {
  const base = detail();
  const permit: BallotHearing['proposal']['effects'][number] = {
    effectId: crypto.randomUUID(),
    kind: 'AUTHORIZE_RECONSIDERATION',
    target: { targetId: originalCase, targetKind: 'PROCEDURE', expectedRevision: '7' },
    payload: { decisionId: originalRuling, permittedScopeDigest: reviewedScope },
  };
  await open(viewer, 'ACTIVE', {
    ...base,
    proposal: { ...base.proposal, affectedTargets: [permit.target], effects: [permit] },
  });
  expect(
    screen.getByText(
      'Authorize reconsideration of decision ' +
        originalRuling +
        ' · Case ' +
        originalCase +
        ' · Case revision 7 · Permitted scope ' +
        reviewedScope,
    ),
  ).toBeVisible();
});
it('shows the current attendance record to a connected official after panel replacement', async () => {
  const view = {
    ...viewer,
    canVote: false,
    canClose: false,
    attendance: { panelRevision: '2', recordedPresent: false, recused: false, presentCount: 1 },
  };
  await open(view);
  expect(screen.getByText('Attendance on panel revision 2 · 1 recorded present')).toBeInTheDocument();
  expect(screen.getByText('Your attendance has not been recorded on this panel.')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Cast ballot' })).toBeNull();
});
it('shows each archived entry with its ordered status and responsible owner before voting', async () => {
  const original = detail();
  const entries = [crypto.randomUUID(), crypto.randomUUID()];
  const venue = crypto.randomUUID(),
    epoch = crypto.randomUUID();
  const effects = (['DNS', 'DNF'] as const).map((status, i) => ({
    effectId: crypto.randomUUID(),
    kind: 'SET_ENTRY_STATUS' as const,
    target: {
      targetKind: 'ENTRY' as const,
      targetId: entries[i]!,
      ownerNodeId: i === 1 ? venue : crypto.randomUUID(),
      ownerEpoch: i === 1 ? epoch : crypto.randomUUID(),
      expectedRevision: String(i + 1),
    },
    payload: { entryId: entries[i]!, status },
  }));
  await open(viewer, 'ACTIVE', {
    ...original,
    proposal: { ...original.proposal, affectedTargets: effects.map((effect) => effect.target), effects },
  });
  expect(screen.getByText('Entry ' + entries[0] + ' · Set status to DNS')).toBeVisible();
  expect(screen.getByText('Entry ' + entries[1] + ' · Set status to DNF')).toBeVisible();
  expect(screen.getByText('Owner ' + venue + ' · Epoch ' + epoch + ' · Source revision 2')).toBeVisible();
});
it('shows the challenged decision and adopted provision before an admissibility vote', async () => {
  const original = detail();
  await open(viewer, 'ACTIVE', {
    ...original,
    filing: { ...original.filing, caseKind: 'APPEAL', appealedDecisionId: originalRuling },
    proposal: {
      ...original.proposal,
      effects: [
        {
          effectId: crypto.randomUUID(),
          kind: 'SET_ADMISSIBILITY',
          target: { targetId: pins.caseId, targetKind: 'PROCEDURE' },
          payload: { caseId: pins.caseId, status: 'INADMISSIBLE', deadlineDispositionId: null },
        },
      ],
    },
  });
  expect(
    screen.getByText('Rule the ordinary appeal against decision ' + originalRuling + ' inadmissible.'),
  ).toBeVisible();
  expect(screen.getByText('Rule references · One 9')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Cast ballot' })).toBeDisabled();
});
it('sends a replacement only against the displayed personal vote and reads the recorded result', async () => {
  await open({ ...viewer, myBallot: { choice: 'NO', ballotId: previousVote } });
  expect(screen.queryByRole('radio', { name: 'Abstain' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Replace ballot' })).toBeDisabled();
  service.vote.mockResolvedValue(ok(newVote));
  service.get.mockResolvedValue(hearingResponse(detail({ ...viewer, myBallot: { choice: 'YES', ballotId: newVote } })));
  fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Replace ballot' }));
  await screen.findByText('Your recorded vote · Yes · ' + newVote);
  expect(service.vote.mock.calls[0]![0]).toMatchObject({
    context,
    commandId: expect.any(String),
    expiresAt: expect.any(String),
    ballotId: expect.any(String),
    choice: 'YES',
    replacesBallotId: previousVote,
    pins,
  });
});
it('requires explicit closure confirmation, a reason when required, and displays sealed IDs', async () => {
  await open({ ...viewer, canVote: false, requiresOutstandingReason: true });
  expect(screen.queryByRole('radio')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Close voting' }));
  expect(service.close).not.toHaveBeenCalled();
  const confirm = screen.getByRole('button', { name: 'Confirm close voting' });
  expect(confirm).toBeDisabled();
  fireEvent.change(screen.getByLabelText('Reason for outstanding ballots'), {
    target: { value: 'Ending documented in minutes' },
  });
  service.close.mockResolvedValue(ok(fixedCut));
  service.get.mockResolvedValue(hearingResponse(detail({ ...viewer, closedBallotIds: [fixedBallot] }, fixedCut)));
  fireEvent.click(confirm);
  await screen.findByText('Closed ballot cut ' + fixedCut);
  expect(screen.getByText('Sealed ballot IDs · ' + fixedBallot)).toBeInTheDocument();
  expect(service.close.mock.calls[0]![0]).toMatchObject({
    context,
    commandId: expect.any(String),
    expiresAt: expect.any(String),
    pins,
    outstandingReason: 'Ending documented in minutes',
  });
  expect(screen.queryByRole('button', { name: 'Close voting' })).toBeNull();
});
it('clears private content on an operator change and ignores responses still in flight', async () => {
  await open({ ...viewer, myBallot: { choice: 'NO', ballotId: privateVote } }, 'RECOVERY');
  expect(screen.queryByRole('button', { name: 'Replace ballot' })).toBeNull();
  let complete!: (value: Awaited<ReturnType<typeof service.get>>) => void;
  service.get.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh hearing' }));
  await act(async () => {
    useOperatorSessionStore.getState().setStatus(operatorStatus(OPERATOR_B));
    complete(hearingResponse(detail({ ...viewer, myBallot: { choice: 'NO', ballotId: privateVote } })));
  });
  expect(screen.queryByText(new RegExp(privateVote))).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect to ballot desk' })).toBeInTheDocument();
});

it('keeps the desk when the operator stays the same, also when the sign-in requirement changes', async () => {
  await open();
  act(() => {
    useOperatorSessionStore.getState().setStatus(operatorStatus(OPERATOR_A));
    useOperatorSessionStore.getState().setStatus(operatorStatus(OPERATOR_A, false));
  });
  expect(screen.queryByRole('button', { name: 'Connect to ballot desk' })).toBeNull();
});

it('shows the consulted official’s response and retries the same reviewed individual decision after a lost acknowledgement', async () => {
  await open();
  const base = detail();
  const policyId = crypto.randomUUID(),
    appointmentId = crypto.randomUUID(),
    adviceId = crypto.randomUUID(),
    adviser = crypto.randomUUID(),
    decision = crypto.randomUUID();
  const sourceDigest = 'sha256:' + 'e'.repeat(64);
  const item: IndividualDetail = {
    filing: base.filing,
    evidence: base.evidence,
    proposal: {
      ...base.proposal,
      expectedCaseRevision: '2',
      effects: [
        {
          effectId: crypto.randomUUID(),
          target: { targetKind: 'PROCEDURE', targetId: pins.caseId },
          kind: 'MANUAL_OUTCOME_ONLY',
          payload: {
            description: 'File the corrected minutes',
            automaticApplication: false,
            evidenceRefs: [{ kind: 'SIGNED_MINUTES', digest: sourceDigest }],
          },
        },
      ],
    },
    review: {
      ...pins,
      personId: context.personId,
      policyId,
      policyRevision: '1',
      appointments: [{ appointmentId, generation: '4', role: 'COMPETITION_JURY' }],
      consultationIds: [adviceId],
      missingConsultationRoles: [],
      state: 'READY',
    },
    advice: [
      {
        ...pins,
        consultationId: adviceId,
        consultedRole: 'TECHNICAL_DELEGATE',
        consultedPersonId: adviser,
        response: 'Review completed.',
      },
    ],
  };
  service.individualProposals.mockResolvedValue(ok({ items: [pins.proposalId], next: null }));
  service.individualReview.mockResolvedValue(ballotDeskContract.procedures.individualReview.output.parse(ok(item)));
  service.issueIndividual
    .mockRejectedValueOnce(new Error('Acknowledgement interrupted'))
    .mockResolvedValueOnce(ok(decision));
  fireEvent.click(screen.getByRole('button', { name: 'Review individual decisions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Review proposal ' + pins.proposalId }));
  await screen.findByText('Manual outcome · File the corrected minutes');
  expect(screen.getByText('Outcome evidence · SIGNED_MINUTES · ' + sourceDigest)).toBeInTheDocument();
  expect(
    await screen.findByText('Consultation · TECHNICAL_DELEGATE · ' + adviser + ' · Review completed.'),
  ).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Issue individual decision' }));
  expect(service.issueIndividual).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm individual decision' }));
  await screen.findByText('Acknowledgement interrupted');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm individual decision' }));
  await screen.findByText('Issued decision ' + decision);
  const [first, retry] = service.issueIndividual.mock.calls;
  expect(first).toEqual(retry);
  expect(first?.[0]).toMatchObject({
    context,
    proposalId: pins.proposalId,
    policyId,
    expectedCaseRevision: '2',
    appointmentId,
    generation: '4',
    consultationIds: [adviceId],
  });
});

const defaultActions: ProcedureView['deskActions'] = {
  canLink: false,
  canCloseHandover: false,
  noticeIds: [],
  routePolicyIds: [],
  referralAuthorities: [],
  applicationBarrierId: null,
};
const procedureResponse = (data: ProcedureView) => ok(procedureView.parse(data));
it('requires a readable receipt for every case before confirming a link', async () => {
  const current: ProcedureView = {
    ...receipt(),
    ...detail().filing,
    decisionHeadId: null,
    caseId: crypto.randomUUID(),
    receiptNumber: crypto.randomUUID(),
    deskActions: { ...defaultActions, canLink: true },
  };
  const other = {
    ...current,
    caseId: crypto.randomUUID(),
    receiptNumber: crypto.randomUUID(),
    sourceReceiptNumber: 'Desk B-18',
    facts: 'Independent report from the second office',
  };
  service.cases.mockResolvedValue(ok({ items: [current.caseId], next: null }));
  service.procedure
    .mockResolvedValueOnce(procedureResponse(current))
    .mockResolvedValueOnce(fail('Case unavailable'))
    .mockResolvedValueOnce(procedureResponse(other));
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  fireEvent.click(await screen.findByRole('button', { name: current.caseId }));
  fireEvent.click(await screen.findByRole('button', { name: 'Link cases' }));
  fireEvent.change(screen.getByLabelText('Related case IDs'), { target: { value: other.caseId } });
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Both reports describe the same register' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  expect(await screen.findByText('Case unavailable')).toBeVisible();
  expect(screen.queryByRole('button', { name: 'Confirm operation' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  const office = await screen.findByRole('region', { name: 'Reviewed records desk' });
  for (const id of [context.origin, context.meetId, context.profileId, current.receiptNumber])
    expect(office).toHaveTextContent(id);
  const review = await screen.findByRole('region', { name: 'Cases to link' });
  for (const identifier of [current.receiptNumber, other.receiptNumber, other.sourceReceiptNumber, other.facts])
    expect(review).toHaveTextContent(identifier);
  expect(service.procedure).toHaveBeenLastCalledWith({ context, caseId: other.caseId });
  fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
  expect(screen.queryByRole('button', { name: 'Confirm operation' })).not.toBeInTheDocument();
  expect(service.recordProcedure).not.toHaveBeenCalled();
});

it('shows the named external office and sends the reviewed procedure edition without admitting the case', async () => {
  const policyId = crypto.randomUUID();
  const policyPin = { manifestDigest: 'sha256:' + '1'.repeat(64), policyRevision: '3' };
  const current: ProcedureView = {
    ...receipt(),
    ...detail().filing,
    decisionHeadId: null,
    caseId: crypto.randomUUID(),
    caseKind: 'EQUIPMENT_FINDING',
    deskActions: {
      ...defaultActions,
      routePolicyIds: [policyId],
      externalProcedures: [{ policyId, referralAuthorities: ['Inspection office'], policyPin }],
      referralAuthorities: [],
    },
  };
  service.cases.mockResolvedValue(ok({ items: [current.caseId], next: null }));
  service.procedure.mockResolvedValue(procedureResponse(current));
  service.recordProcedure.mockResolvedValue(fail('Reviewed edition superseded'));
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  fireEvent.click(await screen.findByRole('button', { name: current.caseId }));
  fireEvent.click(await screen.findByRole('button', { name: 'Select referral procedure' }));
  expect(screen.getByRole('option', { name: /Inspection office/ })).toHaveValue(policyId);
  expect(screen.getByText(/Use the original receipt to compare any copies it returns/)).toBeVisible();
  expect(screen.queryByLabelText('Admissibility finding')).toBeNull();
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Review the inspection report' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Confirm operation' }));
  expect(await screen.findByText('Reviewed edition superseded')).toBeVisible();
  expect(service.recordProcedure.mock.calls[0]?.[0].request.action).toMatchObject({
    operation: 'RouteCase',
    payload: { caseId: current.caseId, policyId, policyPin, admissibility: 'UNDECIDED', bodyId: null },
  });
});

it('shows the filing evidence for a next-action deadline without deriving a clock cutoff', async () => {
  const caseId = crypto.randomUUID();
  const digest = 'sha256:' + '1'.repeat(64);
  const filing: ProcedureView = {
    ...receipt(),
    ...detail().filing,
    decisionHeadId: null,
    caseId,
    caseKind: 'APPEAL',
    evidenceRefs: [{ kind: 'DOCUMENT', digest }],
    deskActions: {
      ...defaultActions,
      routePolicyIds: [],
      referralAuthorities: [],
      appealReview: {
        issuedManifestDigest: digest,
        appealPolicyId: crypto.randomUUID(),
        decisionId: crypto.randomUUID(),
        decisionRevision: '1',
        admissibilityAuthorityPolicyId: crypto.randomUUID(),
        ordinaryAppealAllowed: true,
        finalityRuleRefs: [],
      },
      appealSource: {
        caseId: crypto.randomUUID(),
        service: null,
        receiptNumber: crypto.randomUUID(),
        deadlinePolicy: {
          policyId: crypto.randomUUID(),
          trigger: 'BEFORE_NEXT_ACTION',
          boundary: 'OFFICIAL_REVIEW',
          durationSeconds: null,
          fixedAt: null,
          ruleRefs: [{ edition: 'Adopted bulletin', clause: 'Order of filings' }],
        },
      },
    },
  };
  service.cases.mockResolvedValue(ok({ items: [caseId], next: null }));
  service.procedure
    .mockResolvedValueOnce(procedureResponse(filing))
    .mockResolvedValueOnce(procedureResponse({ ...filing, evidenceRefs: [] }));
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  fireEvent.click(await screen.findByRole('button', { name: caseId }));
  expect(await screen.findByRole('list', { name: 'Evidence cited by the appeal' })).toHaveTextContent(digest);
  const review = screen.getByRole('region', { name: 'Original decision notices' });
  expect(review).toHaveTextContent('Adopted bulletin Order of filings');
  expect(review).not.toHaveTextContent('Within the stated time limit');
  fireEvent.click(screen.getByRole('button', { name: 'Reload case' }));
  expect(await screen.findByText('The appeal receipt cites no evidence.')).toBeVisible();
});

it('shows the collection point, approved period and expiry when reloading the assigned case', async () => {
  const caseId = crypto.randomUUID();
  const change = {
    fromDesk: 'Main desk',
    toDesk: 'Archive counter',
    validFrom: '2026-12-01T12:00:00Z',
    validUntil: '2026-12-01T13:00:00Z',
    ruleRef: { edition: 'Local procedures', clause: '4' },
    impact: 'Collect the paper copy in person.',
    recheckCondition: 'Ask the records clerk if the counter closes.',
    changeDigest: 'sha256:' + '1'.repeat(64),
  };
  const record = (state: NonNullable<ProcedureView['deskActions']['officeCopyDelivery']>['state']): ProcedureView => ({
    ...receipt(),
    ...detail().filing,
    decisionHeadId: null,
    caseId,
    deskActions: { ...defaultActions, officeCopyDelivery: { change, state } },
  });
  const conditional = record('CORRECTION_REQUIRED');
  const correction = {
    findingDigest: 'sha256:' + '2'.repeat(64),
    dueAt: '2026-12-01T12:10:00Z',
    responsiblePersonId: crypto.randomUUID(),
    workOrderCaseId: crypto.randomUUID(),
  };
  service.cases.mockResolvedValue(ok({ items: [caseId], next: null }));
  service.procedure
    .mockResolvedValueOnce(procedureResponse(record('AWAITING_NOTICE')))
    .mockResolvedValueOnce(procedureResponse(record('EXPIRED')))
    .mockResolvedValueOnce(
      procedureResponse({
        ...conditional,
        deskActions: {
          ...conditional.deskActions,
          officeCopyDelivery: { change: { ...change, correction }, state: 'CORRECTION_REQUIRED' },
        },
      }),
    );
  await open();
  fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
  fireEvent.click(await screen.findByRole('button', { name: caseId }));
  const panel = await screen.findByRole('region', { name: 'Temporary document copy collection point' });
  for (const field of [
    change.fromDesk,
    change.toDesk,
    change.validUntil,
    change.ruleRef.edition,
    change.recheckCondition,
    change.changeDigest,
    'awaiting notice',
  ])
    expect(panel).toHaveTextContent(field);
  fireEvent.click(screen.getByRole('button', { name: 'Reload case' }));
  expect(await screen.findByText('At last load · expired')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Reload case' }));
  expect(await screen.findByText('At last load · correction required')).toBeVisible();
  const reloaded = screen.getByRole('region', { name: 'Temporary document copy collection point' });
  for (const value of [correction.dueAt, correction.workOrderCaseId, correction.responsiblePersonId])
    expect(reloaded).toHaveTextContent(value);
});

it.each([
  {
    closure: 'WITHDRAWAL_ACCEPTED',
    action: 'Close after accepted withdrawal',
    closedLabel: 'Closed after withdrawal was accepted',
  },
  { closure: 'INADMISSIBLE', action: 'Close inadmissible appeal', closedLabel: 'Appeal closed as inadmissible' },
] as const)(
  'reviews the original record and confirms the served $closure ruling before closure',
  async ({ closure, action, closedLabel }) => {
    const isWithdrawal = closure === 'WITHDRAWAL_ACCEPTED';
    const id = () => crypto.randomUUID();
    const decisionId = id(),
      noticeId = id(),
      barrierId = decisionId,
      appealedDecisionId = id();
    const withdrawal: NonNullable<ProcedureView['deskActions']['acceptedWithdrawal']> = {
      requestId: id(),
      partyId: id(),
      ruleRef: {
        documentId: id(),
        applicabilityId: id(),
        documentDigest: 'sha256:' + 'a'.repeat(64),
        edition: 'Adopted desk procedure',
        clause: '4.2',
        verification: 'EVENT_ADOPTED',
      },
    };
    const current: ProcedureView = {
      ...receipt(),
      ...detail().filing,
      decisionHeadId: decisionId,
      caseId: id(),
      receiptNumber: id(),
      ...(!isWithdrawal && { caseKind: 'APPEAL', admissibility: 'INADMISSIBLE', appealedDecisionId }),
      lifecycle: 'DECIDED',
      caseRevision: '4',
      deskActions: {
        routePolicyIds: [],
        canLink: false,
        canCloseHandover: false,
        referralAuthorities: [],
        ...(isWithdrawal ? { acceptedWithdrawal: withdrawal } : { canCloseInadmissible: true }),
        noticeIds: [noticeId],
        applicationBarrierId: barrierId,
      },
    };
    const closed = {
      ...current,
      lifecycle: 'CLOSED',
      caseRevision: '5',
      deskActions: { ...current.deskActions, acceptedWithdrawal: undefined, canCloseInadmissible: undefined },
      closureRecord: {
        ...(isWithdrawal ? { closure, acceptedWithdrawal: withdrawal } : { closure }),
        decisionId,
        decisionRevision: '1',
        statusRevision: '3',
        applicationReceiptIds: [id()],
        applicationBarrierId: barrierId,
        noticeIds: [noticeId],
        reason: 'Original records, application and service checked.',
        closedByPersonId: id(),
        closedAt: '2026-12-03T00:00:00Z',
      },
    } satisfies ProcedureView;
    service.cases.mockResolvedValue(ok({ items: [current.caseId], next: null }));
    service.procedure
      .mockResolvedValueOnce(procedureResponse(current))
      .mockResolvedValueOnce(procedureResponse(closed));
    service.recordProcedure.mockResolvedValue(ok(current.caseId));
    await open();
    fireEvent.click(screen.getByRole('button', { name: 'Manage assigned cases' }));
    fireEvent.click(await screen.findByRole('button', { name: current.caseId }));
    fireEvent.click(await screen.findByRole('button', { name: action }));
    const originalDetails = isWithdrawal
      ? [withdrawal.requestId, withdrawal.partyId, 'Adopted desk procedure · 4.2']
      : ['Decision under review · ' + appealedDecisionId];
    for (const detail of originalDetails) expect(screen.getByText(detail)).toBeVisible();
    fireEvent.change(screen.getByLabelText('Reason'), { target: { value: closed.closureRecord.reason } });
    fireEvent.click(screen.getByRole('button', { name: 'Review operation' }));
    expect(await screen.findByText('Service records · ' + noticeId)).toBeVisible();
    expect(screen.getByText('Decision ' + decisionId)).toBeVisible();
    expect(service.recordProcedure).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Confirm operation' }));
    expect(await screen.findByText(closedLabel + ' · ' + closed.closureRecord.reason)).toBeVisible();
    expect(service.recordProcedure.mock.calls[0]![0]).toMatchObject({
      request: {
        action: {
          operation: 'CloseProcedureCase',
          payload: {
            caseId: current.caseId,
            expectedCaseRevision: '4',
            closure,
            decisionId,
            applicationBarrierId: barrierId,
            noticeIds: [noticeId],
          },
        },
      },
    });
    expect(
      screen.getByText(isWithdrawal ? withdrawal.requestId : 'Decision under review · ' + appealedDecisionId),
    ).toBeVisible();
  },
);
