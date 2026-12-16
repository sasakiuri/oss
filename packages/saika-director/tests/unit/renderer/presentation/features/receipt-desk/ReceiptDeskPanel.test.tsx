// SPDX-License-Identifier: MIT
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { ReceiptDeskPanel } from '@/renderer/presentation/features/receipt-desk/ReceiptDeskPanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';

const service = vi.hoisted(() => ({
  connect: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  original: vi.fn(),
  history: vi.fn(),
  receive: vi.fn(),
}));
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
/** The window's operator access status, signed in as `actorId` or signed out. */
const operatorStatus = (actorId: string | null) => ({
  enabled: true,
  setupRequired: false,
  actor: actorId
    ? { id: actorId, name: 'Clerk', permissions: ['OFFICIATE' as const], officialRoles: [], disabled: false }
    : null,
  expiresAt: actorId ? '2026-12-16T10:30:00.000Z' : null,
});
beforeEach(() => {
  vi.resetAllMocks();
  useOperatorSessionStore.setState({ status: operatorStatus(id), actorGeneration: 0 });
});
it('shows a spectator where to report a safety concern before connecting', () => {
  render(<ReceiptDeskPanel onBack={() => {}} />);
  expect(screen.getByText(/report a safety concern to the venue safety officer in person/i)).toBeVisible();
  expect(service.connect).not.toHaveBeenCalled();
});
it('distinguishes a failed receipt lookup from an empty clerk list and identifies outstanding paper checks', async () => {
  arrange('ACTIVE');
  const empty = 'No receipts are visible to this clerk.';
  expect(await screen.findByText(empty)).toBeInTheDocument();
  expect(screen.getByText(/Check other receiving desks and unsynchronized paper registers/)).toBeInTheDocument();
  service.list.mockRejectedValueOnce(new Error('Desk connection lost'));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
  await screen.findByText('Desk connection lost');
  expect(screen.queryByText(empty)).not.toBeInTheDocument();
  expect(screen.getByText('Receipt list unavailable. Refresh to check again.')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh list' }));
  expect(await screen.findByText(empty)).toBeInTheDocument();
  expect(screen.queryByText('Receipt list unavailable. Refresh to check again.')).not.toBeInTheDocument();
});
it('reuses the original case and facts after a lost acknowledgement', async () => {
  arrange('ACTIVE');
  fireEvent.change(await screen.findByLabelText('Original statement'), { target: { value: 'Filing on paper' } });
  fireEvent.change(screen.getByLabelText('Scope'), { target: { value: 'MEET' } });
  fireEvent.change(screen.getByLabelText('Submission medium'), { target: { value: 'PAPER' } });
  const route = screen.getByLabelText('Case route');
  expect(route).toHaveValue('');
  fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  expect(service.receive).not.toHaveBeenCalled();
  fireEvent.change(route, { target: { value: 'SCORE_PROTEST' } });
  service.receive.mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  await screen.findByText('Offline');
  const submitted = service.receive.mock.calls[0]![0];
  expect(submitted).toMatchObject({
    commandId: expect.stringMatching(/^[0-9a-f-]{36}$/),
    expiresAt: expect.any(String),
  });
  expect(submitted.payload.reportedByRef).toBeNull();
  expect(submitted.payload.caseKind).toBe('SCORE_PROTEST');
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
it('keeps the case ID and starts a new request when the clerk edits an unconfirmed draft', async () => {
  arrange('ACTIVE');
  fireEvent.change(await screen.findByLabelText('Original statement'), { target: { value: 'Paper filing' } });
  fireEvent.change(screen.getByLabelText('Scope'), { target: { value: 'MEET' } });
  fireEvent.change(screen.getByLabelText('Submission medium'), { target: { value: 'PAPER' } });
  fireEvent.change(screen.getByLabelText('Case route'), { target: { value: 'OTHER' } });
  service.receive.mockRejectedValueOnce(new Error('The filing request expired.'));
  fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  await screen.findByText('The filing request expired.');
  const original = service.receive.mock.calls[0]![0];
  fireEvent.click(screen.getByRole('button', { name: 'Edit original draft' }));
  fireEvent.change(screen.getByLabelText('Original statement'), { target: { value: 'Corrected paper filing' } });
  service.receive.mockRejectedValueOnce(new Error('Offline'));
  fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  await screen.findByText('Offline');
  const edited = service.receive.mock.calls[1]![0];
  expect(edited.commandId).not.toBe(original.commandId);
  expect(edited.payload.caseId).toBe(original.payload.caseId);
  expect(edited.payload.facts).toBe('Corrected paper filing');
});
it.each([
  ['new profile', '33333333-3333-4333-8333-333333333333', undefined, 'ACTIVE'],
  ['new enrollment key', id, 'a'.repeat(64), 'ACTIVE'],
  ['read-only office', '33333333-3333-4333-8333-333333333333', 'a'.repeat(64), 'REPLAY'],
] as const)(
  'clears an unconfirmed filing when reconnecting to a %s at the same address',
  async (_description, profileId, serverPublicKeySha256, mode) => {
    arrange('ACTIVE');
    fireEvent.change(await screen.findByLabelText('Original statement'), { target: { value: 'Paper petition' } });
    fireEvent.change(screen.getByLabelText('Case route'), { target: { value: 'OTHER' } });
    fireEvent.change(screen.getByLabelText('Scope'), { target: { value: 'MEET' } });
    fireEvent.change(screen.getByLabelText('Submission medium'), { target: { value: 'PAPER' } });
    service.receive.mockRejectedValueOnce(new Error('Connection interrupted'));
    fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
    await screen.findByText('Connection interrupted');
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await screen.findByText('No receipts are visible to this clerk.');
    expect(screen.getByRole('button', { name: 'Retry receipt' })).toBeEnabled();
    service.connect.mockResolvedValueOnce({
      success: true,
      data: {
        context: { ...context, serverPublicKeySha256 },
        profileId,
        mode,
        canReceive: mode === 'ACTIVE',
        expiresAt: new Date(Date.now() + 60000).toISOString(),
      },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Reconnect' }));
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: 'Unconfirmed submission' })).not.toBeInTheDocument(),
    );
    const draft = screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Original statement' });
    expect(draft?.value).toBe(mode === 'ACTIVE' ? '' : undefined);
    expect(service.receive).toHaveBeenCalledTimes(1);
  },
);
it('shows separate acceptance and notification evidence when reviewing an unresolved handover', async () => {
  arrange('RECOVERY');
  const time = '2026-11-13T11:05:00Z';
  const item = { caseId: id, receiptNumber: id, caseKind: 'OTHER', enteredAt: time };
  const accepted = 'sha256:' + 'a'.repeat(64);
  const notified = 'sha256:' + 'b'.repeat(64);
  service.history.mockResolvedValue({ success: true, data: { items: [], next: null } });
  service.list.mockResolvedValue({ success: true, data: { items: [item], next: null } });
  service.get.mockResolvedValue({
    success: true,
    data: {
      ...item,
      caseRevision: '4',
      facts: 'Received at the general desk',
      lifecycle: 'CLOSED',
      admissibility: 'UNDECIDED',
      scope: { coverage: 'MEET', meetId: id, eventIds: [], roundIds: [], attemptIds: [], cellIds: [] },
      received: { occurredAt: time },
      evidenceRefs: [],
      referral: {
        referralId: id,
        authorityName: 'Review office',
        reason: 'Specialist review',
        referredAt: time,
        referredByPersonId: id,
      },
      closureRecord: {
        closure: 'CLOSED_UNRESOLVED',
        reason: 'Transferred',
        closedAt: time,
        closedByPersonId: id,
        handover: {
          referralId: id,
          responsiblePersonId: id,
          nextAction: 'Review the file',
          outstandingObligations: ['Appeal pending'],
          acceptanceEvidence: [{ kind: 'SIGNED_MINUTES', digest: accepted }],
          notificationEvidence: [{ kind: 'NOTICE_PROOF', digest: notified }],
        },
      },
    },
  });
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(id) }));
  expect(await screen.findByText('Outstanding · Appeal pending')).toBeVisible();
  fireEvent.click(screen.getByText('Handover evidence'));
  const acceptance = screen.getByRole('list', { name: 'Acceptance evidence' });
  const notification = screen.getByRole('list', { name: 'Notification evidence' });
  expect(within(acceptance).getByText('SIGNED_MINUTES · ' + accepted)).toBeVisible();
  expect(within(notification).getByText('NOTICE_PROOF · ' + notified)).toBeVisible();
  expect(screen.getByText('Closed by ' + id + ' · ' + time)).toBeVisible();
  fireEvent.click(screen.getByText('Referral record'));
  expect(screen.getByText('Referred by ' + id + ' · ' + time)).toBeVisible();
});
it('keeps the selected receipt visible when its original cannot be downloaded', async () => {
  const item = { caseId: id, receiptNumber: id, caseKind: 'OTHER', enteredAt: new Date().toISOString() };
  arrange('RECOVERY');
  service.list.mockResolvedValue({ success: true, data: { items: [item], next: null } });
  service.get.mockResolvedValue({
    success: true,
    data: {
      ...item,
      caseRevision: '1',
      facts: 'Paper filing',
      lifecycle: 'OPEN',
      admissibility: 'UNDECIDED',
      scope: { coverage: 'MEET', meetId: id, eventIds: [], roundIds: [], attemptIds: [], cellIds: [] },
      received: { occurredAt: null },
      evidenceRefs: [],
    },
  });
  service.original.mockRejectedValue(new Error('Original receipt unavailable'));
  fireEvent.click(await screen.findByRole('button', { name: new RegExp(id) }));
  fireEvent.click(await screen.findByRole('button', { name: 'Download original receipt' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Original receipt unavailable');
  expect(service.original).toHaveBeenCalledWith({ context, caseId: id });
  expect(screen.getByRole('heading', { name: 'Receipt ' + id })).toBeInTheDocument();
  expect(screen.getByRole('button', { name: new RegExp(id) })).toBeInTheDocument();
});
it("clears the previous clerk's receipts when the window's operator changes", async () => {
  const item = { caseId: id, receiptNumber: id, caseKind: 'OTHER', enteredAt: new Date().toISOString() };
  arrange('RECOVERY');
  service.list.mockResolvedValue({ success: true, data: { items: [item], next: null } });
  expect(await screen.findByRole('button', { name: new RegExp(id) })).toBeInTheDocument();

  act(() => useOperatorSessionStore.getState().setStatus(operatorStatus(null)));

  expect(screen.queryByRole('button', { name: new RegExp(id) })).not.toBeInTheDocument();
  expect(screen.queryByText('Clerk ' + id)).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Connect to receipt desk' })).toBeEnabled();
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

it('preserves independent paper and oral time evidence on a late entry, including an unknown incident time', async () => {
  arrange('ACTIVE');
  fireEvent.change(await screen.findByLabelText('Original statement'), {
    target: { value: 'Reported at the local desk on the previous day.' },
  });
  fireEvent.change(screen.getByLabelText('Scope'), { target: { value: 'MEET' } });
  fireEvent.change(screen.getByLabelText('Submission medium'), { target: { value: 'ORAL' } });
  const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  const digest = 'sha256:' + '6'.repeat(64);
  set('Case route', 'OTHER');
  set('Reported at (local time)', '2026-11-13T09:25');
  set('Report time basis', 'OFFICIAL_ATTESTATION');
  set('Report uncertainty (ms)', '60000');
  set('Report time evidence', 'SIGNED_MINUTES ' + digest);
  set('Receipt time basis', 'RECEIPT');
  set('Receipt uncertainty (ms)', '0');
  set('Receipt time evidence', 'NOTICE_PROOF ' + digest);
  set('Original record entered at (local time)', '2026-11-13T09:27');
  set('Incident time basis', 'DOCUMENT');
  set('Incident time evidence', 'DOCUMENT ' + digest);
  set('Report uncertainty (ms)', '9223372036854775808');
  fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  expect(await screen.findByText(/reportedTime.uncertaintyMs/)).toBeInTheDocument();
  expect(service.receive).not.toHaveBeenCalled();
  set('Report uncertainty (ms)', '60000');
  service.receive.mockRejectedValueOnce(new Error('Unacknowledged'));
  fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  await screen.findByText('Unacknowledged');
  const { payload } = service.receive.mock.calls[0]![0];
  expect(payload.reportedTime).toMatchObject({
    occurredAt: new Date('2026-11-13T09:25').toISOString(),
    basis: 'OFFICIAL_ATTESTATION',
    uncertaintyMs: '60000',
    evidenceRefs: [{ kind: 'SIGNED_MINUTES', digest }],
  });
  expect(payload.receiptEvidence).toMatchObject({
    occurredAt: null,
    recordedAt: new Date('2026-11-13T09:27').toISOString(),
    basis: 'RECEIPT',
    uncertaintyMs: '0',
    evidenceRefs: [{ kind: 'NOTICE_PROOF', digest }],
  });
  expect(payload.incidentTime).toMatchObject({
    occurredAt: null,
    basis: 'DOCUMENT',
    uncertaintyMs: null,
    evidenceRefs: [{ kind: 'DOCUMENT', digest }],
  });
  expect(payload.synchronizedAt).toBeNull();
});

it('requires the original offset for a repeated local time and refuses a skipped venue time', async () => {
  arrange('ACTIVE');
  fireEvent.change(await screen.findByLabelText('Original statement'), {
    target: { value: 'Paper report from the other venue.' },
  });
  const set = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
  set('Scope', 'MEET');
  set('Submission medium', 'PAPER');
  set('Case route', 'OTHER');
  set('Source time zone', 'America/New_York');
  set('Reported at (local time)', '2026-03-08T02:30');
  const record = () => fireEvent.click(screen.getByRole('button', { name: 'Record receipt' }));
  record();
  expect(await screen.findByText(/does not exist in America\/New_York/)).toBeInTheDocument();
  set('Reported at (local time)', '2026-11-01T01:30');
  record();
  expect(await screen.findByText(/occurs twice/)).toBeInTheDocument();
  expect(service.receive).not.toHaveBeenCalled();
  set('Reported at (local time) UTC offset', '-04:00');
  set('Received at (local time)', '2026-11-01T01:30');
  set('Received at (local time) UTC offset', '-05:00');
  service.receive.mockRejectedValueOnce(new Error('Retained locally'));
  record();
  await screen.findByText('Retained locally');
  const { payload } = service.receive.mock.calls[0]![0];
  expect(payload.reportedTime).toMatchObject({
    occurredAt: '2026-11-01T05:30:00.000Z',
    occurredSource: { localTime: '2026-11-01T01:30', timeZone: 'America/New_York', offset: '-04:00' },
  });
  expect(payload.receiptEvidence).toMatchObject({
    occurredAt: '2026-11-01T06:30:00.000Z',
    occurredSource: { localTime: '2026-11-01T01:30', timeZone: 'America/New_York', offset: '-05:00' },
  });
  service.receive.mockResolvedValueOnce({ success: true, data: payload.caseId });
  service.get.mockResolvedValueOnce({
    success: true,
    data: {
      ...payload,
      received: payload.receiptEvidence,
      receiptNumber: id,
      caseRevision: '1',
      enteredAt: new Date().toISOString(),
      admissibility: 'UNDECIDED',
      lifecycle: 'OPEN',
    },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Retry receipt' }));
  expect(
    await screen.findByText('2026-11-01T05:30:00.000Z · 2026-11-01T01:30-04:00 (America/New_York)'),
  ).toBeInTheDocument();
  expect(screen.getByText('2026-11-01T06:30:00.000Z · 2026-11-01T01:30-05:00 (America/New_York)')).toBeInTheDocument();
});
