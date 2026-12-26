// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { downloadFile } from '@/renderer/presentation/features/shared/common/downloadFile';
import { ResultNoticePanel } from '@/renderer/presentation/features/result-publication/ResultNoticePanel';
import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';
import { resultPublicationService } from '@/renderer/services';
import type { ResultNoticeRegisterDto } from '@/shared/ipc/contracts/resultNotice.schema';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
vi.mock('@/renderer/presentation/features/shared/common/downloadFile', () => ({ downloadFile: vi.fn() }));

const eventId = '11111111-1111-4111-8111-111111111111';
const first = '22222222-2222-4222-8222-222222222222';
const second = '33333333-3333-4333-8333-333333333333';
const deliveryId = '44444444-4444-4444-8444-444444444444';
const followUpId = '55555555-5555-4555-8555-555555555555';
const editions: ResultNoticeRegisterDto['editions'] = [
  {
    publicationId: first,
    version: 1,
    purpose: 'PRELIMINARY_RESULTS',
    snapshotRevision: 'a'.repeat(64),
    publishedAt: '2026-05-01T09:00:00.000Z',
  },
  {
    publicationId: second,
    version: 2,
    purpose: 'FINAL_RESULTS',
    snapshotRevision: 'b'.repeat(64),
    publishedAt: '2026-05-01T11:00:00.000Z',
  },
];
const delivery: ResultNoticeRegisterDto['records'][number] = {
  id: deliveryId,
  publicationId: first,
  deliveryId: null,
  occurredAt: '2026-05-01T09:30:00.000Z',
  recordedAt: '2026-05-01T09:31:00.000Z',
  recordedBy: 'Clerk',
  details: {
    kind: 'DELIVERY',
    channel: 'EMAIL',
    officialPosting: false,
    audience: 'Team leaders',
    reference: 'Mail 1',
  },
};
const followUp: ResultNoticeRegisterDto['records'][number] = {
  id: followUpId,
  publicationId: first,
  deliveryId,
  occurredAt: '2026-05-01T12:00:00.000Z',
  recordedAt: '2026-05-01T12:01:00.000Z',
  recordedBy: 'Clerk',
  details: { kind: 'FOLLOW_UP', outcome: 'RECIPIENT_NOTIFIED', reference: 'Call 1' },
};
const notice = {
  ...editions[1]!,
  eventId,
  resultScope: 'QUALIFICATION' as const,
  eventName: 'Air Rifle Men',
  channel: 'BOARD' as const,
  officialPosting: true,
  checkedAt: '2026-05-01T11:05:00.000Z',
  state: 'FINAL',
  protestPending: false,
  content: 'Results notice',
  sha256: 'c'.repeat(64),
};

function renderOpen() {
  const view = render(<ResultNoticePanel eventId={eventId} resultScope="QUALIFICATION" />);
  fireEvent.click(screen.getByText('Result distribution notices'));
  return view;
}

function change(label: string, value: string, container: HTMLElement = document.body) {
  fireEvent.change(within(container).getByLabelText(label), { target: { value } });
}

describe('ResultNoticePanel', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    useOperatorSessionStore.setState({ status: null, actorGeneration: 0 });
  });

  it('reads the register only once opened and shows a failed read as its message or the value', async () => {
    vi.mocked(resultPublicationService.getNoticeRegister)
      .mockResolvedValueOnce(fail('Register unavailable'))
      .mockRejectedValueOnce('offline');
    const { unmount } = render(<ResultNoticePanel eventId={eventId} resultScope="QUALIFICATION" />);
    expect(resultPublicationService.getNoticeRegister).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('Result distribution notices'));
    expect(await screen.findByText('Register unavailable')).toBeVisible();
    expect(resultPublicationService.getNoticeRegister).toHaveBeenCalledWith({
      eventId,
      resultScope: 'QUALIFICATION',
    });
    unmount();

    renderOpen();
    expect(await screen.findByText('offline')).toBeVisible();
  });

  it('ignores a failed read of the previous event after the event changed', async () => {
    const otherEventId = '66666666-6666-4666-8666-666666666666';
    let failFirst!: (response: ReturnType<typeof fail>) => void;
    vi.mocked(resultPublicationService.getNoticeRegister)
      .mockReturnValueOnce(
        new Promise((resolve) => {
          failFirst = resolve;
        }),
      )
      .mockResolvedValueOnce(ok({ editions: [], records: [] }));
    const { rerender } = renderOpen();
    await waitFor(() => expect(resultPublicationService.getNoticeRegister).toHaveBeenCalledTimes(1));
    rerender(<ResultNoticePanel eventId={otherEventId} resultScope="QUALIFICATION" />);
    expect(await screen.findByText('No results have been published for this event.')).toBeVisible();

    await act(async () => failFirst(fail('Register of the previous event unavailable')));

    expect(screen.queryByText('Register of the previous event unavailable')).not.toBeInTheDocument();
    expect(resultPublicationService.getNoticeRegister).toHaveBeenLastCalledWith({
      eventId: otherEventId,
      resultScope: 'QUALIFICATION',
    });
  });

  it('says when the event has no published edition', async () => {
    vi.mocked(resultPublicationService.getNoticeRegister).mockResolvedValue(ok({ editions: [], records: [] }));
    renderOpen();
    expect(await screen.findByText('No results have been published for this event.')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Download recipient notice' })).not.toBeInTheDocument();
  });

  it('downloads the notice of the latest edition only and fills in its digest', async () => {
    vi.mocked(resultPublicationService.getNoticeRegister).mockResolvedValue(ok({ editions, records: [] }));
    vi.mocked(resultPublicationService.prepareNotice)
      .mockResolvedValueOnce(fail('Publication changed'))
      .mockResolvedValueOnce(ok(notice));
    renderOpen();
    const edition = await screen.findByLabelText('Published edition');
    expect(edition).toHaveValue(second);
    const download = screen.getByRole('button', { name: 'Download recipient notice' });
    expect(download).toBeEnabled();
    change('Published edition', first);
    expect(download).toBeDisabled();
    change('Published edition', second);
    change('Distribution channel', 'BOARD');
    fireEvent.click(screen.getByLabelText(/Official posting on the designated channel/));
    expect(download).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Record completed delivery' })).toBeDisabled();
    change('Channel designation reference', 'Board 1');
    expect(download).toBeEnabled();

    fireEvent.click(download);
    expect(await screen.findByText('Publication changed')).toBeVisible();
    expect(downloadFile).not.toHaveBeenCalled();
    fireEvent.click(download);
    await waitFor(() =>
      expect(screen.getByLabelText('Notice file SHA-256 (if prepared in Director)')).toHaveValue(notice.sha256),
    );
    expect(screen.queryByText('Publication changed')).not.toBeInTheDocument();
    expect(resultPublicationService.prepareNotice).toHaveBeenLastCalledWith({
      eventId,
      resultScope: 'QUALIFICATION',
      publicationId: second,
      channel: 'BOARD',
      officialPosting: true,
      designationReference: 'Board 1',
    });
    expect(downloadFile).toHaveBeenCalledTimes(1);
    const [name, blob] = vi.mocked(downloadFile).mock.calls[0]!;
    expect(name).toBe(`result-notice-v2-${second}-board-posting.txt`);
    expect(blob.type).toBe('text/plain;charset=utf-8');
    const text = await new Promise<string>((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.readAsText(blob);
    });
    expect(text).toBe('Results notice');
  });

  it('records a completed delivery, keeps the entries of a failed one and clears them once saved', async () => {
    vi.mocked(resultPublicationService.getNoticeRegister).mockResolvedValue(ok({ editions, records: [] }));
    type SaveResponse = Awaited<ReturnType<typeof resultPublicationService.recordNotice>>;
    let resolveSave: ((response: SaveResponse) => void) | undefined;
    vi.mocked(resultPublicationService.recordNotice)
      .mockResolvedValueOnce(fail('Delivery rejected'))
      .mockReturnValueOnce(
        new Promise<SaveResponse>((resolve) => {
          resolveSave = resolve;
        }),
      );
    renderOpen();
    await screen.findByLabelText('Published edition');
    change('Notice file SHA-256 (if prepared in Director)', 'd'.repeat(64));
    change('Recipients', 'Team leaders');
    change('Delivered or posted at', '2026-05-01T10:00');
    change('Delivery record reference', 'Mail 2');
    change('Delivery recorded by (if signed out)', ' Clerk ');
    const record = screen.getByRole('button', { name: 'Record completed delivery' });
    fireEvent.click(record);
    expect(await screen.findByText('Delivery rejected')).toBeVisible();
    expect(screen.getByLabelText('Recipients')).toHaveValue('Team leaders');
    const expected = {
      eventId,
      resultScope: 'QUALIFICATION',
      publicationId: second,
      channel: 'EMAIL',
      officialPosting: false,
      id: expect.any(String),
      kind: 'DELIVERY',
      artifactSha256: 'd'.repeat(64),
      audience: 'Team leaders',
      reference: 'Mail 2',
      occurredAt: new Date('2026-05-01T10:00').toISOString(),
      recordedBy: 'Clerk',
    };
    expect(resultPublicationService.recordNotice).toHaveBeenLastCalledWith(expected);

    fireEvent.click(record);
    await waitFor(() => expect(record).toBeDisabled());
    expect(screen.getByRole('button', { name: 'Download recipient notice' })).toBeDisabled();
    expect(screen.queryByText('Delivery rejected')).not.toBeInTheDocument();
    const calls = vi.mocked(resultPublicationService.recordNotice).mock.calls;
    expect(calls[1]![0]).toEqual(expected);
    expect(calls[1]![0].id).toBe(calls[0]![0].id);
    await act(async () => resolveSave!(ok({ editions, records: [{ ...delivery, publicationId: second }] })));
    expect(screen.getByLabelText('Recipients')).toHaveValue('');
    expect(screen.getByLabelText('Delivery record reference')).toHaveValue('');
    expect(screen.getByText(/Version 2 · FINAL_RESULTS · Email · Information copy · Team leaders/)).toBeVisible();
    expect(record).toBeEnabled();
  });

  it('lists the deliveries with their follow-ups and records a replacement for a later edition', async () => {
    vi.mocked(resultPublicationService.getNoticeRegister).mockResolvedValue(
      ok({ editions, records: [delivery, followUp] }),
    );
    vi.mocked(resultPublicationService.recordNotice).mockResolvedValueOnce(
      ok({ editions, records: [delivery, followUp] }),
    );
    renderOpen();
    const summary = await screen.findByText(
      /Version 1 · PRELIMINARY_RESULTS · Email · Information copy · Team leaders/,
    );
    const entry = summary.closest('details')!;
    fireEvent.click(summary);
    expect(within(entry).getByText(/2026-05-01T09:30:00.000Z · Mail 1 · Recorded by Clerk/)).toBeVisible();
    expect(within(entry).getByText('Recipient notified · 2026-05-01T12:00:00.000Z · Call 1 · Clerk')).toBeVisible();
    expect(within(entry).getByRole('option', { name: 'Replacement sent' })).toBeEnabled();
    change('Copy follow-up', 'REPLACEMENT_SENT', entry);
    change('Replacement edition', second, entry);
    change('Follow-up time', '2026-05-01T12:30', entry);
    change('Follow-up record reference', 'Mail 3', entry);
    fireEvent.click(within(entry).getByRole('button', { name: 'Record follow-up' }));
    await waitFor(() =>
      expect(resultPublicationService.recordNotice).toHaveBeenCalledWith({
        eventId,
        resultScope: 'QUALIFICATION',
        id: expect.any(String),
        kind: 'FOLLOW_UP',
        deliveryId,
        outcome: 'REPLACEMENT_SENT',
        replacementPublicationId: second,
        reference: 'Mail 3',
        occurredAt: new Date('2026-05-01T12:30').toISOString(),
        recordedBy: undefined,
      }),
    );
    await waitFor(() => expect(within(entry).getByLabelText('Follow-up record reference')).toHaveValue(''));
  });

  it('closes the notices when the operator changes', async () => {
    vi.mocked(resultPublicationService.getNoticeRegister).mockResolvedValue(ok({ editions, records: [] }));
    renderOpen();
    await screen.findByLabelText('Published edition');
    act(() => useOperatorSessionStore.setState({ actorGeneration: 1 }));
    expect(screen.queryByLabelText('Published edition')).not.toBeInTheDocument();
    expect(screen.getByText('Result distribution notices').closest('details')).not.toHaveAttribute('open');
  });
});
