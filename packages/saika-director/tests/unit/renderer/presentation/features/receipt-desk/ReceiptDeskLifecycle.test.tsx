// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { PartySubmissions } from '@/renderer/presentation/features/receipt-desk/PartySubmissions';
import { ReceiptDeskPanel } from '@/renderer/presentation/features/receipt-desk/ReceiptDeskPanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import type { DeskReceipt, DeskSession, ReceiptHistoryEntry } from '@/shared/ipc/contracts/receiptDesk.contract';

const service = vi.hoisted(() => ({
  connect: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  original: vi.fn(),
  history: vi.fn(),
  receive: vi.fn(),
  recordSubmission: vi.fn(),
}));
vi.mock('@/renderer/services', () => ({ receiptDeskService: service }));
const id = '11111111-1111-4111-8111-111111111111';
const context = { origin: 'https://desk.test', workspaceId: id, meetId: id, principalId: id };
const success = <T,>(data: T) => ({ success: true, data });
const summary = (receiptNumber: string) => ({
  caseId: 'case-' + receiptNumber,
  receiptNumber,
  caseKind: 'OTHER',
  enteredAt: '2026-12-01T09:00:00Z',
});
function receipt(receiptNumber: string) {
  return {
    ...summary(receiptNumber),
    caseRevision: '1',
    facts: 'Paper filing',
    lifecycle: 'OPEN',
    admissibility: 'UNDECIDED',
    scope: { coverage: 'MEET', meetId: id, eventIds: [], roundIds: [], attemptIds: [], cellIds: [] },
    received: { occurredAt: null },
    evidenceRefs: [],
  };
}
function connect(items: unknown[], expiresAt = new Date(Date.now() + 90000).toISOString()) {
  service.connect.mockResolvedValue(
    success({ context, mode: 'RECOVERY', canReceive: false, canLinkAppeal: false, profileId: id, expiresAt }),
  );
  service.list.mockResolvedValue(success({ items, next: null }));
  service.history.mockResolvedValue(success({ items: [], next: null }));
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
  connect([summary('R-1')], new Date(Date.now() + 100).toISOString());
  expect(await screen.findByRole('button', { name: /^R-1/ })).toBeInTheDocument();
  expect(await screen.findByRole('alert')).toHaveTextContent(
    'The Director session expired. Sign in to reopen your receipts.',
  );
  expect(receiptButton('R-1')).toBeNull();
  expect(screen.getByText('Disconnected')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Connect to receipt desk' })).toBeEnabled();
});

it('keeps the connection but forgets the receipts after a failed reconnect', async () => {
  connect([summary('R-1')]);
  service.get.mockResolvedValue(success(receipt('R-1')));
  fireEvent.click(await screen.findByRole('button', { name: /^R-1/ }));
  expect(await screen.findByRole('heading', { name: 'Receipt R-1' })).toBeInTheDocument();
  service.connect.mockRejectedValueOnce(new Error('Node offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Node offline');
  expect(screen.queryByRole('heading', { name: 'Receipt R-1' })).toBeNull();
  expect(receiptButton('R-1')).toBeNull();
  expect(screen.getByText('Receipt list unavailable. Refresh to check again.')).toBeInTheDocument();
  expect(screen.getByRole('region', { name: 'Receipt desk connection' })).toHaveTextContent('Last request failed');
  expect(screen.getByRole('button', { name: 'Reconnect' })).toBeEnabled();
});

it('names the receipt desk when a failure has no message', async () => {
  connect([summary('R-1')]);
  await screen.findByRole('button', { name: /^R-1/ });
  service.list.mockRejectedValueOnce({});
  fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('The receipt desk is unavailable.');
});

it('ignores a receipt list still in flight when the operator changes', async () => {
  connect([summary('R-1')]);
  await screen.findByRole('button', { name: /^R-1/ });
  let complete!: (value: unknown) => void;
  service.list.mockImplementation(() => new Promise((resolve) => (complete = resolve)));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
  await act(async () => {
    useOperatorSessionStore.getState().setStatus({
      enabled: true,
      setupRequired: false,
      actor: null,
      expiresAt: null,
    });
    complete(success({ items: [summary('R-2')], next: null }));
  });
  expect(receiptButton('R-1')).toBeNull();
  expect(receiptButton('R-2')).toBeNull();
  expect(screen.getByRole('button', { name: 'Connect to receipt desk' })).toBeEnabled();
});

it('lists each receipt once when the next page repeats one', async () => {
  service.connect.mockResolvedValue(
    success({
      context,
      mode: 'RECOVERY',
      canReceive: false,
      canLinkAppeal: false,
      profileId: id,
      expiresAt: new Date(Date.now() + 90000).toISOString(),
    }),
  );
  service.list
    .mockResolvedValueOnce(success({ items: [summary('R-1'), summary('R-2')], next: 'cursor' }))
    .mockResolvedValueOnce(success({ items: [summary('R-2'), summary('R-3')], next: null }));
  render(<ReceiptDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to receipt desk' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Load more receipts' }));
  await screen.findByRole('button', { name: /^R-3/ });
  expect(service.list).toHaveBeenLastCalledWith({ context, after: 'cursor' });
  expect(screen.getAllByRole('button', { name: /^R-\d/ }).map((button) => button.textContent?.slice(0, 3))).toEqual([
    'R-1',
    'R-2',
    'R-3',
  ]);
  expect(screen.queryByRole('button', { name: 'Load more receipts' })).toBeNull();
});

it('lists each history entry once when the next page repeats one', async () => {
  const entry = (entryId: string, text: string): ReceiptHistoryEntry =>
    ({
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
    }) as unknown as ReceiptHistoryEntry;
  service.history
    .mockResolvedValueOnce(success({ items: [entry('a', 'First'), entry('b', 'Second')], next: 'cursor' }))
    .mockResolvedValueOnce(success({ items: [entry('b', 'Second'), entry('c', 'Third')], next: null }));
  const session = {
    context,
    profileId: id,
    canReceive: false,
    canLinkAppeal: false,
    canRecordSubmission: false,
    mode: 'RECOVERY',
    expiresAt: new Date(Date.now() + 60000).toISOString(),
  } as DeskSession;
  render(<PartySubmissions session={session} receipt={{ caseId: id, caseRevision: '3' } as DeskReceipt} />);
  fireEvent.click(await screen.findByRole('button', { name: 'Load more history' }));
  await screen.findByText('Third');
  expect(service.history).toHaveBeenLastCalledWith({ context, caseId: id, after: 'cursor' });
  expect(screen.getAllByText(/^(First|Second|Third)$/).map((text) => text.textContent)).toEqual([
    'First',
    'Second',
    'Third',
  ]);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'Load more history' })).toBeNull());
});
