// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PartySubmissions } from '@/renderer/presentation/features/receipt-desk/PartySubmissions';
import { ReceiptDeskPanel } from '@/renderer/presentation/features/receipt-desk/ReceiptDeskPanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import type { DeskReceiptSummary, ReceiptHistoryEntry } from '@/shared/ipc/contracts/receiptDesk.contract';
import { receiptDeskService } from '@/renderer/services';
import { ok } from '../../../../../helpers/renderer/serviceResponses';
import { id, context, deskSession, summary, receipt } from './fixtures';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const service = vi.mocked(receiptDeskService);

const first = 'a1111111-1111-4111-8111-111111111111';
const second = 'a2222222-2222-4222-8222-222222222222';
const third = 'a3333333-3333-4333-8333-333333333333';
const cursor = 'ffffffff-ffff-4fff-8fff-ffffffffffff';
function connect(items: DeskReceiptSummary[], expiresAt = new Date(Date.now() + 90000).toISOString()) {
  service.connect.mockResolvedValue(ok(deskSession('RECOVERY', { expiresAt })));
  service.list.mockResolvedValue(ok({ items, next: null }));
  service.history.mockResolvedValue(ok({ items: [], next: null }));
  render(<ReceiptDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to receipt desk' }));
}
const receiptButton = (receiptNumber: string) =>
  screen.queryByRole('button', { name: new RegExp('^' + receiptNumber) });
beforeEach(() => {
  vi.resetAllMocks();
  useOperatorSessionStore.setState({
    status: {
      enabled: true,
      setupRequired: false,
      actor: { id, name: 'Clerk', permissions: ['OFFICIATE'], officialRoles: [], disabled: false },
      expiresAt: '2026-12-16T10:30:00.000Z',
    },
    actorGeneration: 0,
  });
});
afterEach(() => {
  vi.useRealTimers();
});

it("forgets the clerk's receipts and asks for a new sign-in when the desk connection expires", async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  connect([summary(first)], new Date(Date.now() + 100).toISOString());
  expect(await screen.findByRole('button', { name: new RegExp('^' + first) })).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The Director session expired. Sign in to reopen your receipts.',
  );
  expect(receiptButton(first)).toBeNull();
  expect(screen.getByText('Disconnected')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Connect to receipt desk' })).toBeEnabled();
});

it('keeps the connection but forgets the receipts after a failed reconnect', async () => {
  connect([summary(first)]);
  service.get.mockResolvedValue(ok(receipt(summary(first))));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp('^' + first) }));
  expect(await screen.findByRole('heading', { name: 'Receipt ' + first })).toBeInTheDocument();
  service.connect.mockRejectedValueOnce(new Error('Node offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Node offline');
  expect(screen.queryByRole('heading', { name: 'Receipt ' + first })).toBeNull();
  expect(receiptButton(first)).toBeNull();
  expect(screen.getByText('Receipt list unavailable. Refresh to check again.')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Receipt desk connection' })).toHaveTextContent('Last request failed');
  expect(screen.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
});

it('names the receipt desk when a failure has no message', async () => {
  connect([summary(first)]);
  await screen.findByRole('button', { name: new RegExp('^' + first) });
  service.list.mockRejectedValueOnce({});
  fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The receipt desk is unavailable.');
});

it('ignores a receipt list still in flight when the operator changes', async () => {
  connect([summary(first)]);
  await screen.findByRole('button', { name: new RegExp('^' + first) });
  let complete!: (value: Awaited<ReturnType<typeof service.list>>) => void;
  service.list.mockImplementation(() => new Promise((resolve) => (complete = resolve)));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
  await act(async () => {
    useOperatorSessionStore.getState().setStatus({
      enabled: true,
      setupRequired: false,
      actor: null,
      expiresAt: null,
    });
    complete(ok({ items: [summary(second)], next: null }));
  });
  expect(receiptButton(first)).toBeNull();
  expect(receiptButton(second)).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect to receipt desk' })).toBeEnabled();
});

it('lists each receipt once when the next page repeats one', async () => {
  service.connect.mockResolvedValue(ok(deskSession('RECOVERY')));
  service.list
    .mockResolvedValueOnce(ok({ items: [summary(first), summary(second)], next: cursor }))
    .mockResolvedValueOnce(ok({ items: [summary(second), summary(third)], next: null }));
  render(<ReceiptDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to receipt desk' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Load more receipts' }));
  await screen.findByRole('button', { name: new RegExp('^' + third) });
  expect(service.list).toHaveBeenLastCalledWith({ context, after: cursor });
  expect(
    screen.getAllByRole('button', { name: /^a[123]/ }).map((button) => button.textContent?.slice(0, first.length)),
  ).toEqual([first, second, third]);
  expect(screen.queryByRole('button', { name: 'Load more receipts' })).toBeNull();
});

it('lists each history entry once when the next page repeats one', async () => {
  const entry = (entryId: string, text: string): ReceiptHistoryEntry => ({
    revision: '2',
    recordDigest: 'sha256:' + '0'.repeat(64),
    record: {
      operation: 'RecordPartySubmission',
      workspaceId: id,
      caseId: id,
      entryId,
      partyId: id,
      submissionKind: 'STATEMENT',
      text,
      evidenceRefs: [],
      received: {
        occurredAt: null,
        recordedAt: '2026-12-01T09:00:00Z',
        basis: 'UNKNOWN',
        uncertaintyMs: null,
        evidenceRefs: [],
      },
      recordedByPrincipalId: id,
      recordedByPersonId: null,
      enteredAt: '2026-12-01T09:00:00Z',
    },
  });
  service.history
    .mockResolvedValueOnce(ok({ items: [entry(first, 'First'), entry(second, 'Second')], next: cursor }))
    .mockResolvedValueOnce(ok({ items: [entry(second, 'Second'), entry(third, 'Third')], next: null }));
  render(<PartySubmissions session={deskSession('RECOVERY')} receipt={receipt({ caseRevision: '3' })} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Load more history' }));
  await screen.findByText('Third');
  expect(service.history).toHaveBeenLastCalledWith({ context, caseId: id, after: cursor });
  expect(screen.getAllByText(/^(First|Second|Third)$/).map((text) => text.textContent)).toEqual([
    'First',
    'Second',
    'Third',
  ]);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more history' })).toBeNull());
});
