// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { BallotDeskPanel } from '@/renderer/presentation/features/ballot-desk/BallotDeskPanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';

import { ballotDeskService } from '@/renderer/services';
import { ok } from '../../../../../helpers/renderer/serviceResponses';
import { context, pins, viewer, hearing, detail, connectResponse, hearingResponse } from './fixtures';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const service = vi.mocked(ballotDeskService);

const OPERATOR = '00000000-0000-4000-8000-00000000000a';
const ballotId = crypto.randomUUID();
const privateVote = 'Your recorded vote · No · ' + ballotId;
const recorded = () =>
  hearingResponse(detail({ ...viewer, canVote: false, canClose: false, myBallot: { choice: 'NO', ballotId } }));
function connect(expiresAt = new Date(Date.now() + 90000).toISOString()) {
  service.connect.mockResolvedValue(connectResponse('ACTIVE', expiresAt));
  service.list.mockResolvedValue(ok({ items: [hearing()], next: null }));
  service.get.mockResolvedValue(recorded());
  render(<BallotDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to ballot desk' }));
}
async function openHearing() {
  connect();
  fireEvent.click(await screen.findByRole('button', { name: 'Open hearing ' + pins.proposalId }));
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
  let complete!: (value: Awaited<ReturnType<typeof service.get>>) => void;
  service.get.mockImplementation(() => new Promise((resolve) => (complete = resolve)));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh hearing' }));
  await act(async () => {
    setHidden(true);
    complete(recorded());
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
  expect(await screen.findByRole('button', { name: 'Open hearing ' + pins.proposalId })).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent('Your session expired. Sign in and reconnect.');
  expect(screen.queryByRole('button', { name: 'Open hearing ' + pins.proposalId })).toBeNull();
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
  expect(screen.queryByRole('button', { name: 'Open hearing ' + pins.proposalId })).toBeNull();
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
  service.connect.mockResolvedValue(connectResponse());
  const first = crypto.randomUUID(),
    second = crypto.randomUUID(),
    third = crypto.randomUUID(),
    cursor = crypto.randomUUID();
  service.list
    .mockResolvedValueOnce(ok({ items: [hearing(first), hearing(second)], next: cursor }))
    .mockResolvedValueOnce(ok({ items: [hearing(second), hearing(third)], next: null }));
  render(<BallotDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to ballot desk' }));
  fireEvent.click(await screen.findByRole('button', { name: 'More hearings' }));
  await screen.findByRole('button', { name: 'Open hearing ' + third });
  expect(service.list).toHaveBeenLastCalledWith({ context, after: cursor });
  expect(
    screen.getAllByRole('button', { name: /^Open hearing / }).map((button) => button.getAttribute('aria-label')),
  ).toEqual(['Open hearing ' + first, 'Open hearing ' + second, 'Open hearing ' + third]);
  expect(screen.queryByRole('button', { name: 'More hearings' })).toBeNull();
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh hearings' })).toBeEnabled());
});
