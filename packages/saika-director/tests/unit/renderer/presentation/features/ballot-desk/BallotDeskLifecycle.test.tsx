// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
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
const wrap = <T,>(data: T) => ({ success: true, data });
const OPERATOR = '00000000-0000-4000-8000-00000000000a';
const hearing = (proposalId: string) => ({ caseId: 'case', proposalId, closedCutId: null });
function detail(proposalId: string) {
  return {
    hearing: {
      ...hearing(proposalId),
      panelId: 'panel',
      panelRevision: '1',
      proposalDigest: 'proposal-hash',
      evidenceCutDigest: 'cut-hash',
      ballotRevision: '2',
      viewer: {
        personId: 'voter',
        myBallot: { choice: 'NO', ballotId: 'private-ballot' },
        canVote: false,
        canClose: false,
        allowAbstain: false,
        requiresOutstandingReason: false,
        closedBallotIds: [],
      },
    },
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
    proposal: { findings: 'Findings', reasoning: 'Reasoning', effects: [], ruleRefs: [] },
    evidence: { caseRevision: '2', cutId: 'cut', evidenceIds: [], partySubmissionIds: [], consultationIds: [] },
  };
}
const privateVote = 'Your recorded vote · No · private-ballot';
function connect(expiresAt = new Date(Date.now() + 90000).toISOString()) {
  service.connect.mockResolvedValue(wrap({ context, mode: 'ACTIVE', expiresAt }));
  service.list.mockResolvedValue(wrap({ items: [hearing('proposal')], next: null }));
  service.get.mockResolvedValue(wrap(detail('proposal')));
  render(<BallotDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to ballot desk' }));
}
async function openHearing() {
  connect();
  fireEvent.click(await screen.findByRole('button', { name: 'Open hearing proposal' }));
  await screen.findByText(privateVote);
}
function setHidden(hidden: boolean) {
  Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
  document.dispatchEvent(new Event('visibilitychange'));
}
beforeEach(() => {
  vi.resetAllMocks();
  useOperatorSessionStore.setState({
    status: {
      enabled: true,
      setupRequired: false,
      actor: { id: OPERATOR, name: 'Jury member', permissions: ['OFFICIATE'], officialRoles: [], disabled: false },
      expiresAt: '2026-12-16T10:30:00.000Z',
    },
    actorGeneration: 0,
  });
});
afterEach(() => {
  Reflect.deleteProperty(document, 'hidden');
  vi.useRealTimers();
});

it('forgets the hearing when the window is hidden and ignores a response still in flight', async () => {
  await openHearing();
  let complete!: (value: unknown) => void;
  service.get.mockImplementation(() => new Promise((resolve) => (complete = resolve)));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh hearing' }));
  await act(async () => {
    setHidden(true);
    complete(wrap(detail('proposal')));
  });
  expect(screen.queryByText(privateVote)).toBeNull();
  expect(screen.queryByRole('region', { name: 'Ballot desk connection' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect to ballot desk' })).toBeEnabled();
  expect(screen.queryByRole('alert')).toBeNull();
});

it('keeps the hearing when the window becomes visible', async () => {
  await openHearing();
  act(() => setHidden(false));
  expect(screen.getByText(privateVote)).toBeInTheDocument();
});

it('forgets the desk and asks for a new sign-in when the desk connection expires', async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  connect(new Date(Date.now() + 100).toISOString());
  expect(await screen.findByRole('button', { name: 'Open hearing proposal' })).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('Your session expired. Sign in and reconnect.');
  expect(screen.queryByRole('button', { name: 'Open hearing proposal' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect to ballot desk' })).toBeEnabled();
});

it('forgets the desk after a failed request and asks to reconnect before checking the record', async () => {
  await openHearing();
  service.get.mockRejectedValueOnce(new Error('Node offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh hearing' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'Node offline Reconnect to check the recorded vote or closure.',
  );
  expect(screen.queryByText(privateVote)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Open hearing proposal' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect to ballot desk' })).toBeEnabled();
});

it('names the ballot desk when a failure has no message', async () => {
  await openHearing();
  service.get.mockRejectedValueOnce({});
  fireEvent.click(screen.getByRole('button', { name: 'Refresh hearing' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The ballot desk is unavailable. Reconnect to check the recorded vote or closure.',
  );
});

it('forgets the shown hearing as soon as the official refreshes the hearings', async () => {
  await openHearing();
  service.connect.mockReturnValueOnce(new Promise(() => {}));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh hearings' }));
  expect(screen.queryByText(privateVote)).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect to ballot desk' })).toBeDisabled();
});

it('lists each hearing once when the next page repeats one', async () => {
  service.connect.mockResolvedValue(
    wrap({ context, mode: 'ACTIVE', expiresAt: new Date(Date.now() + 90000).toISOString() }),
  );
  service.list
    .mockResolvedValueOnce(wrap({ items: [hearing('first'), hearing('second')], next: 'cursor' }))
    .mockResolvedValueOnce(wrap({ items: [hearing('second'), hearing('third')], next: null }));
  render(<BallotDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to ballot desk' }));
  fireEvent.click(await screen.findByRole('button', { name: 'More hearings' }));
  await screen.findByRole('button', { name: 'Open hearing third' });
  expect(service.list).toHaveBeenLastCalledWith({ context, after: 'cursor' });
  expect(
    screen.getAllByRole('button', { name: /^Open hearing / }).map((button) => button.getAttribute('aria-label')),
  ).toEqual(['Open hearing first', 'Open hearing second', 'Open hearing third']);
  expect(screen.queryByRole('button', { name: 'More hearings' })).toBeNull();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh hearings' })).toBeEnabled());
});
