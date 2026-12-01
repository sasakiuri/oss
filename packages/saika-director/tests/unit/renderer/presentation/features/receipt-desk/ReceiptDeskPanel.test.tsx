// SPDX-License-Identifier: MIT
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ReceiptDeskPanel } from '@/renderer/presentation/features/receipt-desk/ReceiptDeskPanel';

const service = vi.hoisted(() => ({ connect: vi.fn(), list: vi.fn(), get: vi.fn(), receive: vi.fn() }));
vi.mock('@/renderer/services', () => ({ receiptDeskService: service }));
const id = '11111111-1111-4111-8111-111111111111';
const context = { origin: 'https://desk.test', workspaceId: id, meetId: id, principalId: id };
function arrange(mode: 'ACTIVE' | 'RECOVERY') {
  service.connect.mockResolvedValue({
    success: true,
    data: {
      context,
      mode,
      canReceive: mode === 'ACTIVE',
      canLinkAppeal: mode === 'ACTIVE',
      profileId: id,
      expiresAt: new Date(Date.now() + 90000).toISOString(),
    },
  });
  service.list.mockResolvedValue({ success: true, data: { items: [], next: null } });
  render(<ReceiptDeskPanel onBack={() => {}} />);
  fireEvent.click(screen.getByRole('button', { name: 'Connect to receipt desk' }));
}
beforeEach(() => vi.resetAllMocks());
it('reuses the original case and facts after a lost acknowledgement', async () => {
  arrange('ACTIVE');
  fireEvent.change(await screen.findByLabelText('Original statement'), { target: { value: 'Filing on paper' } });
  fireEvent.change(screen.getByLabelText('Scope'), { target: { value: 'MEET' } });
  fireEvent.change(screen.getByLabelText('Submission medium'), { target: { value: 'PAPER' } });
  service.receive.mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  await screen.findByText('Offline');
  const submitted = service.receive.mock.calls[0]![0];
  expect(submitted.payload.reportedByRef).toBeNull();
  expect(submitted.payload.facts).toBe('Filing on paper');
  service.receive.mockResolvedValueOnce({ success: true, data: submitted.payload.caseId });
  service.get.mockResolvedValueOnce({
    success: true,
    data: {
      ...submitted.payload,
      receiptNumber: id,
      caseRevision: '1',
      received: submitted.payload.receiptEvidence,
      enteredAt: new Date().toISOString(),
      admissibility: 'UNDECIDED',
      lifecycle: 'OPEN',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Retry receipt' }));
  await screen.findByText('Receipt ' + id);
  expect(service.receive.mock.calls[1]![0]).toEqual(submitted);
  expect(service.get).toHaveBeenCalledWith({ context, caseId: submitted.payload.caseId });
});
it('offers the local filing route offline and no filing control in recovery', async () => {
  arrange('RECOVERY');
  expect(await screen.findByText('This connection permits reading existing receipts.')).toBeInTheDocument();
  expect(screen.getByText(/oral or paper filing at the designated local desk/)).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Record receipt' })).toBeNull();
});
it('records the cited decision only for an appeal', async () => {
  arrange('ACTIVE');
  const route = await screen.findByLabelText('Case route');
  expect(screen.queryByLabelText('Decision ID (if known)')).toBeNull();
  fireEvent.change(route, { target: { value: 'APPEAL' } });
  fireEvent.change(screen.getByLabelText('Decision ID (if known)'), { target: { value: id } });
  fireEvent.change(screen.getByLabelText('Scope'), { target: { value: 'MEET' } });
  fireEvent.change(screen.getByLabelText('Submission medium'), { target: { value: 'PAPER' } });
  fireEvent.change(screen.getByLabelText('Original statement'), {
    target: { value: 'Please review the listed decision' },
  });
  service.receive.mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  await screen.findByText('Offline');
  expect(service.receive.mock.calls[0]![0].payload).toMatchObject({ caseKind: 'APPEAL', appealedDecisionId: id });
});
