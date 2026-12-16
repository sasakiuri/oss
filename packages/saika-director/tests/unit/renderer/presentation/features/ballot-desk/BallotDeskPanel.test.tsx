// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { BallotDeskPanel } from '@/renderer/presentation/features/ballot-desk/BallotDeskPanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';

const service = vi.hoisted(() => ({
  connect: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  vote: vi.fn(),
  close: vi.fn(),
  cases: vi.fn(),
  procedure: vi.fn(),
  recordProcedure: vi.fn(),
  individualProposals: vi.fn(),
  individualReview: vi.fn(),
  issueIndividual: vi.fn(),
}));
vi.mock('@/renderer/services', () => ({ ballotDeskService: service }));
const context = {
  origin: 'https://desk.test',
  profileId: 'office-profile',
  principalId: 'account',
  personId: 'voter',
  meetId: 'meet',
  workspaceId: 'workspace',
};
const pins = {
  caseId: 'case',
  proposalId: 'proposal',
  panelId: 'panel',
  panelRevision: '1',
  proposalDigest: 'proposal-hash',
  evidenceCutDigest: 'cut-hash',
  ballotRevision: '2',
};
const viewer = {
  personId: 'voter',
  myBallot: null as null | { choice: string; ballotId: string },
  canVote: true,
  canClose: true,
  allowAbstain: false,
  requiresOutstandingReason: false,
  closedBallotIds: [] as string[],
};
const wrap = <T,>(data: T) => ({ success: true, data });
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
function detail(view = viewer, closedCutId: string | null = null) {
  return {
    hearing: { ...pins, closedCutId, viewer: view },
    filing: {
      evidenceRefs: [],
      received: { evidenceRefs: [] },
      reportedTime: null,
      incidentTime: null,
      scope: { coverage: 'MEET', eventIds: [], roundIds: [], attemptIds: [], cellIds: [] },
      facts: 'A filing',
      caseKind: 'GENERAL_PROTEST',
      receiptNumber: 'receipt',
      caseRevision: '2',
    },
    proposal: {
      findings: 'Findings',
      reasoning: 'Reasoning',
      effects: [{ effectId: 'referral', kind: 'REFERRAL_ONLY', payload: { externalAuthorityName: 'Panel B' } }],
      ruleRefs: [{ edition: 'One', clause: '9' }],
    },
    evidence: {
      caseRevision: '2',
      cutId: 'cut',
      evidenceIds: [],
      partySubmissionIds: ['submission'],
      consultationIds: [],
    },
  };
}
async function open(view = viewer, mode = 'ACTIVE', selected: unknown = detail(view)) {
  service.connect.mockResolvedValue(wrap({ context, mode, expiresAt: new Date(Date.now() + 90000).toISOString() }));
  service.list.mockResolvedValue(wrap({ items: [{ ...pins, closedCutId: null }], next: null }));
  service.get.mockResolvedValue(wrap(selected));
  render(<BallotDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to ballot desk' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Open hearing proposal' }));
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
  const permit = {
    effectId: 'permit',
    kind: 'AUTHORIZE_RECONSIDERATION',
    target: { targetId: 'original-case', targetKind: 'PROCEDURE', expectedRevision: '7' },
    payload: { decisionId: 'original-ruling', permittedScopeDigest: 'reviewed-scope' },
  };
  await open(viewer, 'ACTIVE', { ...base, proposal: { ...base.proposal, effects: [permit] } });
  expect(
    screen.getByText(
      'Authorize reconsideration of decision original-ruling · Case original-case · Case revision 7 · Permitted scope reviewed-scope',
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
  const effects = ['DNS', 'DNF'].map((status, i) => ({
    effectId: 'correction-' + i,
    kind: 'SET_ENTRY_STATUS',
    target: {
      targetKind: 'ENTRY',
      targetId: 'entry-' + i,
      ownerNodeId: 'venue-' + i,
      ownerEpoch: 'epoch-' + i,
      expectedRevision: String(i + 1),
    },
    payload: { entryId: 'entry-' + i, status },
  }));
  await open(viewer, 'ACTIVE', { ...original, proposal: { ...original.proposal, effects } });
  expect(screen.getByText('Entry entry-0 · Set status to DNS')).toBeVisible();
  expect(screen.getByText('Entry entry-1 · Set status to DNF')).toBeVisible();
  expect(screen.getByText('Owner venue-1 · Epoch epoch-1 · Source revision 2')).toBeVisible();
});
it('shows the challenged decision and adopted provision before an admissibility vote', async () => {
  const original = detail();
  await open(viewer, 'ACTIVE', {
    ...original,
    filing: { ...original.filing, caseKind: 'APPEAL', appealedDecisionId: 'original-ruling' },
    proposal: {
      ...original.proposal,
      effects: [
        {
          effectId: 'finding',
          kind: 'SET_ADMISSIBILITY',
          target: { targetId: 'case', targetKind: 'PROCEDURE' },
          payload: { caseId: 'case', status: 'INADMISSIBLE', deadlineDispositionId: null },
        },
      ],
    },
  });
  expect(screen.getByText('Rule the ordinary appeal against decision original-ruling inadmissible.')).toBeVisible();
  expect(screen.getByText('Rule references · One 9')).toBeVisible();
  expect(screen.getByRole('button', { name: 'Cast ballot' })).toBeDisabled();
});
it('sends a replacement only against the displayed personal vote and reads the recorded result', async () => {
  await open({ ...viewer, myBallot: { choice: 'NO', ballotId: 'old' } });
  expect(screen.queryByRole('radio', { name: 'Abstain' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Replace ballot' })).toBeDisabled();
  service.vote.mockResolvedValue(wrap('new'));
  service.get.mockResolvedValue(wrap(detail({ ...viewer, myBallot: { choice: 'YES', ballotId: 'new' } })));
  fireEvent.click(screen.getByRole('radio', { name: 'Yes' }));
  fireEvent.click(screen.getByRole('button', { name: 'Replace ballot' }));
  await screen.findByText('Your recorded vote · Yes · new');
  expect(service.vote.mock.calls[0]![0]).toMatchObject({
    context,
    commandId: expect.any(String),
    expiresAt: expect.any(String),
    ballotId: expect.any(String),
    choice: 'YES',
    replacesBallotId: 'old',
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
  service.close.mockResolvedValue(wrap('fixed-cut'));
  service.get.mockResolvedValue(wrap(detail({ ...viewer, closedBallotIds: ['fixed-id'] }, 'fixed-cut')));
  fireEvent.click(confirm);
  await screen.findByText('Closed ballot cut fixed-cut');
  expect(screen.getByText('Sealed ballot IDs · fixed-id')).toBeInTheDocument();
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
  await open({ ...viewer, myBallot: { choice: 'NO', ballotId: 'private' } }, 'RECOVERY');
  expect(screen.queryByRole('button', { name: 'Replace ballot' })).toBeNull();
  let complete!: (value: unknown) => void;
  service.get.mockImplementation(
    () =>
      new Promise((resolve) => {
        complete = resolve;
      }),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh hearing' }));
  await act(async () => {
    useOperatorSessionStore.getState().setStatus(operatorStatus(OPERATOR_B));
    complete(wrap(detail({ ...viewer, myBallot: { choice: 'NO', ballotId: 'private' } })));
  });
  expect(screen.queryByText(/private/)).toBeNull();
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
  const item = {
    ...base,
    proposal: {
      ...base.proposal,
      expectedCaseRevision: '2',
      effects: [
        {
          effectId: 'manual',
          kind: 'MANUAL_OUTCOME_ONLY',
          payload: {
            description: 'File the corrected minutes',
            automaticApplication: false,
            evidenceRefs: [{ kind: 'SIGNED_MINUTES', digest: 'source-hash' }],
          },
        },
      ],
    },
    review: {
      ...pins,
      personId: context.personId,
      policyId: 'policy',
      policyRevision: '1',
      appointments: [{ appointmentId: 'appointment', generation: '4', role: 'COMPETITION_JURY' }],
      consultationIds: ['advice'],
      missingConsultationRoles: [],
      state: 'READY',
    },
    advice: [
      {
        consultationId: 'advice',
        consultedRole: 'TECHNICAL_DELEGATE',
        consultedPersonId: 'adviser',
        response: 'Review completed.',
      },
    ],
  };
  service.individualProposals.mockResolvedValue(wrap({ items: ['proposal'], next: null }));
  service.individualReview.mockResolvedValue(wrap(item));
  service.issueIndividual
    .mockRejectedValueOnce(new Error('Acknowledgement interrupted'))
    .mockResolvedValueOnce(wrap('decision'));
  fireEvent.click(screen.getByRole('button', { name: 'Review individual decisions' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Review proposal proposal' }));
  await screen.findByText('Manual outcome · File the corrected minutes');
  expect(screen.getByText('Outcome evidence · SIGNED_MINUTES · source-hash')).toBeInTheDocument();
  expect(await screen.findByText(/TECHNICAL_DELEGATE · adviser · Review completed/)).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Issue individual decision' }));
  expect(service.issueIndividual).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Confirm individual decision' }));
  await screen.findByText('Acknowledgement interrupted');
  fireEvent.click(screen.getByRole('button', { name: 'Confirm individual decision' }));
  await screen.findByText('Issued decision decision');
  const [first, retry] = service.issueIndividual.mock.calls;
  expect(first).toEqual(retry);
  expect(first?.[0]).toMatchObject({
    context,
    proposalId: 'proposal',
    policyId: 'policy',
    expectedCaseRevision: '2',
    appointmentId: 'appointment',
    generation: '4',
    consultationIds: ['advice'],
  });
});

it('requires a readable receipt for every case before confirming a link', async () => {
  const current = {
    ...detail().filing,
    caseId: crypto.randomUUID(),
    receiptNumber: crypto.randomUUID(),
    deskActions: { canLink: true, routePolicyIds: [], referralAuthorities: [] },
  };
  const other = {
    ...current,
    caseId: crypto.randomUUID(),
    receiptNumber: crypto.randomUUID(),
    sourceReceiptNumber: 'Desk B-18',
    facts: 'Independent report from the second office',
  };
  service.cases.mockResolvedValue(wrap({ items: [current.caseId], next: null }));
  service.procedure
    .mockResolvedValueOnce(wrap(current))
    .mockResolvedValueOnce({ success: false, error: { message: 'Case unavailable' } })
    .mockResolvedValueOnce(wrap(other));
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
  const current = {
    ...detail().filing,
    caseId: crypto.randomUUID(),
    caseKind: 'EQUIPMENT_FINDING',
    deskActions: {
      routePolicyIds: [policyId],
      externalProcedures: [{ policyId, referralAuthorities: ['Inspection office'], policyPin }],
      referralAuthorities: [],
    },
  };
  service.cases.mockResolvedValue(wrap({ items: [current.caseId], next: null }));
  service.procedure.mockResolvedValue(wrap(current));
  service.recordProcedure.mockResolvedValue({ success: false, error: { message: 'Reviewed edition superseded' } });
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
  const filing = {
    ...detail().filing,
    caseId,
    caseKind: 'APPEAL',
    evidenceRefs: [{ kind: 'DOCUMENT', digest }],
    deskActions: {
      routePolicyIds: [],
      referralAuthorities: [],
      appealReview: {
        decisionId: crypto.randomUUID(),
        decisionRevision: '1',
        admissibilityAuthorityPolicyId: crypto.randomUUID(),
        ordinaryAppealAllowed: true,
        finalityRuleRefs: [],
      },
      appealSource: {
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
  service.cases.mockResolvedValue(wrap({ items: [caseId], next: null }));
  service.procedure.mockResolvedValueOnce(wrap(filing)).mockResolvedValueOnce(wrap({ ...filing, evidenceRefs: [] }));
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
  const record = (state: string) => ({
    ...detail().filing,
    caseId,
    deskActions: { canLink: false, routePolicyIds: [], referralAuthorities: [], officeCopyDelivery: { change, state } },
  });
  const conditional = record('CORRECTION_REQUIRED');
  const correction = {
    findingDigest: 'sha256:' + '2'.repeat(64),
    dueAt: '2026-12-01T12:10:00Z',
    responsiblePersonId: crypto.randomUUID(),
    workOrderCaseId: crypto.randomUUID(),
  };
  service.cases.mockResolvedValue(wrap({ items: [caseId], next: null }));
  service.procedure
    .mockResolvedValueOnce(wrap(record('AWAITING_NOTICE')))
    .mockResolvedValueOnce(wrap(record('EXPIRED')))
    .mockResolvedValueOnce(
      wrap({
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
])(
  'reviews the original record and confirms the served $closure ruling before closure',
  async ({ closure, action, closedLabel }) => {
    const isWithdrawal = closure === 'WITHDRAWAL_ACCEPTED';
    const id = () => crypto.randomUUID();
    const decisionId = id(),
      noticeId = id(),
      barrierId = decisionId,
      appealedDecisionId = id();
    const withdrawal = {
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
    const current = {
      ...detail().filing,
      caseId: id(),
      receiptNumber: id(),
      ...(!isWithdrawal && { caseKind: 'APPEAL', admissibility: 'INADMISSIBLE', appealedDecisionId }),
      lifecycle: 'DECIDED',
      caseRevision: '4',
      decisionHeadId: decisionId,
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
        closure,
        ...(isWithdrawal && { acceptedWithdrawal: withdrawal }),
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
    };
    service.cases.mockResolvedValue(wrap({ items: [current.caseId], next: null }));
    service.procedure.mockResolvedValueOnce(wrap(current)).mockResolvedValueOnce(wrap(closed));
    service.recordProcedure.mockResolvedValue(wrap(current.caseId));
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
