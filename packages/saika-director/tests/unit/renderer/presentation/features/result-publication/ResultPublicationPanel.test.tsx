import { resultPublicationService } from '@/renderer/services';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { ResultPublicationPanel } from '@/renderer/presentation/features/result-publication/ResultPublicationPanel';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { getStatus, publishPreliminary, registerProtest, resolveProtest, recordDeadlineRuling, publishOfficial } =
  vi.mocked(resultPublicationService, true);

vi.mock('@/renderer/presentation/features/observation-reviews/ObservationReviewsPanel', () => ({
  ObservationReviewsPanel: () => null,
}));
import type { ResultPublicationStatusDto, PublicationRow } from '@/shared/ipc/contracts/resultPublication.contract';

const status = {
  eventId: 'event',
  resultScope: 'QUALIFICATION',
  publicationSnapshotRevision: null,
  officialPublishedAt: null,
  approvalId: null,
  status: 'DRAFT',
  publicationRevision: '0',
  currentRows: [],
  publishedRows: null,
  currentSnapshotRevision: 'a'.repeat(64),
  preliminaryId: null,
  postedAt: null,
  protestEndsAt: null,
  publicationCurrent: false,
  canPublishOfficial: false,
  canRegisterProtest: false,
  history: [],
  issues: [],
  openProtestReferences: [],
} satisfies ResultPublicationStatusDto;
describe('Preliminary posting confirmation', () => {
  it('transcribes a signed deadline for the displayed revision in UTC and keeps a rejected entry available', async () => {
    getStatus.mockResolvedValue(
      ok({
        ...status,
        resultScope: 'QUALIFICATION',
        status: 'DEADLINE_REVIEW',
        preliminaryId: 'revised',
        publicationCurrent: true,
        canRegisterProtest: true,
      }),
    );
    recordDeadlineRuling.mockResolvedValue(fail('The ruling refers to another posting'));
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    expect(await screen.findByText('Under review')).toBeVisible();
    const enter = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    enter('Deadline in the ruling (UTC)', '2026-11-01T01:15:00');
    enter('Issuing authority', 'Panel');
    enter('Adopted rule and clause', 'Meet rules §2');
    enter('Grounds for the deadline', 'Original deadline confirmed.');
    enter('Signed ruling reference', 'R-17');
    enter('Recorder name', 'Clerk');
    fireEvent.click(screen.getByRole('button', { name: 'Record signed ruling' }));
    expect(await screen.findByText('The ruling refers to another posting')).toBeVisible();
    expect(recordDeadlineRuling).toHaveBeenCalledWith({
      eventId: 'event',
      resultScope: 'QUALIFICATION',
      preliminaryId: 'revised',
      protestEndsAt: '2026-11-01T01:15:00.000Z',
      issuedBy: 'Panel',
      ruleReference: 'Meet rules §2',
      reason: 'Original deadline confirmed.',
      evidenceReference: 'R-17',
      recordedBy: 'Clerk',
    });
    expect(screen.getByLabelText('Signed ruling reference')).toHaveValue('R-17');
  });

  it('keeps the competing draft and shows all new entries before accepting the reviewed journal', async () => {
    const row: PublicationRow = {
      resultId: 'one',
      playerName: 'Lee',
      affiliation: 'Central',
      totalScore: 10,
      rank: 1,
      entryStatus: 'COMPETING',
      classificationCode: null,
    };
    const draft = { ...status, currentRows: [row, { ...row, resultId: 'two', playerName: 'Baker' }] };
    const latest = {
      ...draft,
      publishedRows: [
        { ...row, affiliation: 'East', rank: 0, entryStatus: 'OOC' },
        { ...row, resultId: 'three', playerName: 'Chen' },
      ],
      publicationRevision: '1',
      preliminaryId: 'winner',
      status: 'PRELIMINARY',
      history: [
        {
          type: 'PRELIMINARY_PUBLISHED',
          id: 'winner',
          eventId: 'event',
          resultScope: 'QUALIFICATION',
          preliminaryId: 'winner',
          protestEndsAt: null,
          officialName: 'First officer',
          recordedAt: '2026-08-29T01:00:00Z',
          postedAt: '2026-08-29T01:00:00Z',
          postingLocation: 'Board A',
          postingReference: 'Sheet A',
          snapshotRevision: 'b'.repeat(64),
        },
      ],
    } satisfies ResultPublicationStatusDto;
    getStatus
      .mockResolvedValueOnce(ok(draft))
      .mockResolvedValueOnce(fail('Journal offline'))
      .mockResolvedValue(ok(latest));
    publishPreliminary
      .mockResolvedValueOnce(fail('The publication journal changed.', 'PUBLICATION_001'))
      .mockResolvedValueOnce(ok({ ...latest, publicationRevision: '2', publicationCurrent: true }));
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    fireEvent.change(await screen.findByLabelText('Result publication official'), {
      target: { value: 'Second officer' },
    });
    fireEvent.change(screen.getByLabelText('Posting destination'), { target: { value: 'Board B' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record preliminary posting' }));
    expect(await screen.findByText('Journal offline')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Record preliminary posting' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Reload journal' }));
    expect(await screen.findByText('Added since your review')).toBeVisible();
    expect(screen.getByText(/First officer.*Board A.*Sheet A/)).toBeVisible();
    expect(screen.getByText(new RegExp(latest.history[0]!.snapshotRevision))).toBeVisible();
    expect(screen.getByText(/Your preliminary posting/)).toHaveTextContent(status.currentSnapshotRevision);
    expect(screen.getByText('Lee · Affiliation · Central → East')).toBeVisible();
    expect(screen.getByText('Lee · Rank · 1 → Unranked')).toBeVisible();
    expect(screen.getByText('Lee · Entry · COMPETING → OOC')).toBeVisible();
    expect(screen.getByText('Baker · Only in your list')).toBeVisible();
    expect(screen.getByText('Chen · Only in published list')).toBeVisible();
    expect(screen.getByLabelText('Posting destination')).toHaveValue('Board B');
    const retry = screen.getByRole('button', { name: 'Record revised posting' });
    expect(retry).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Use reviewed journal' }));
    fireEvent.click(retry);
    await waitFor(() =>
      expect(publishPreliminary).toHaveBeenLastCalledWith(
        expect.objectContaining({
          expectedPublicationRevision: '1',
          posting: { snapshotRevision: status.currentSnapshotRevision, location: 'Board B' },
        }),
      ),
    );
  });

  it('shows the successful revision and reloads current status if an earlier publication is returned', async () => {
    getStatus
      .mockResolvedValueOnce(ok(status))
      .mockResolvedValueOnce(fail('Desk offline'))
      .mockResolvedValue(
        ok({
          ...status,
          status: 'DEADLINE_REVIEW',
          preliminaryId: 'newer',
          publicationRevision: '2',
          publicationCurrent: true,
        }),
      );
    publishPreliminary.mockResolvedValueOnce(ok({ ...status, status: 'PRELIMINARY', publicationRevision: '1' }));
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    fireEvent.change(await screen.findByLabelText('Result publication official'), { target: { value: 'Clerk' } });
    fireEvent.change(screen.getByLabelText('Posting destination'), { target: { value: 'Board' } });
    fireEvent.click(screen.getByRole('button', { name: 'Record preliminary posting' }));
    expect(await screen.findByText('Publication recorded at journal revision 1.')).toBeVisible();
    expect(await screen.findByText('Desk offline')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Record preliminary posting' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Reload journal' }));
    expect(await screen.findByText('Under review')).toBeVisible();
    expect(screen.getByText('Publication recorded at journal revision 1.')).toBeVisible();
  });

  it('binds an earlier posting to the displayed revision and keeps failed confirmation visible', async () => {
    getStatus.mockResolvedValue(ok(status));
    publishPreliminary.mockResolvedValue(fail('Result revision changed'));
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    const button = await screen.findByRole('button', { name: 'Record preliminary posting' });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Result publication official'), { target: { value: 'RTS Officer' } });
    fireEvent.change(screen.getByLabelText('Posting destination'), { target: { value: 'Main board' } });
    fireEvent.change(screen.getByLabelText('Posting time'), { target: { value: 'EARLIER' } });
    expect(button).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Actual posting time (local)'), {
      target: { value: '2026-09-09T10:05:00' },
    });
    fireEvent.click(button);
    await waitFor(() =>
      expect(publishPreliminary).toHaveBeenCalledWith({
        eventId: 'event',
        resultScope: 'QUALIFICATION',
        officialName: 'RTS Officer',
        expectedPublicationRevision: '0',
        posting: {
          snapshotRevision: status.currentSnapshotRevision,
          location: 'Main board',
          postedAt: new Date('2026-09-09T10:05:00').toISOString(),
        },
      }),
    );
    expect(await screen.findByText('Result revision changed')).toBeVisible();
  });
});

describe('Result publication errors', () => {
  it('shows a failed status load as its message or the fallback text', async () => {
    getStatus.mockResolvedValueOnce(fail('Event not found'));
    const { unmount } = render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    expect(await screen.findByText('Event not found')).toBeVisible();
    unmount();

    getStatus.mockRejectedValueOnce('offline');
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    expect(await screen.findByText('Failed to load result publication status')).toBeVisible();
  });

  it('shows failed publication commands as their messages or the fallback text', async () => {
    getStatus.mockResolvedValue(
      ok({
        ...status,
        status: 'PROTEST_PENDING',
        preliminaryId: 'preliminary',
        publicationCurrent: true,
        canRegisterProtest: true,
        canPublishOfficial: true,
        openProtestReferences: ['P-1'],
      }),
    );
    registerProtest.mockResolvedValueOnce(fail('The protest is already registered'));
    // An incomplete failure must still show the fallback message.
    vi.mocked(resolveProtest, { partial: true }).mockResolvedValueOnce({ success: false });
    publishOfficial.mockResolvedValueOnce(fail('Results are not approved')).mockRejectedValueOnce('offline');
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    fireEvent.change(await screen.findByLabelText('Result publication official'), {
      target: { value: 'RTS Officer' },
    });

    fireEvent.change(screen.getByLabelText('Score protest reference'), { target: { value: 'P-2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Register' }));
    expect(await screen.findByText('The protest is already registered')).toBeVisible();
    expect(screen.getByLabelText('Score protest reference')).toHaveValue('P-2');

    fireEvent.click(screen.getByRole('button', { name: 'Resolve' }));
    fireEvent.change(screen.getByLabelText('Resolution for P-1'), { target: { value: 'Rejected' } });
    fireEvent.click(screen.getByRole('button', { name: 'Append resolution' }));
    expect(await screen.findByText('Publication command failed')).toBeVisible();
    expect(screen.getByLabelText('Resolution for P-1')).toHaveValue('Rejected');

    fireEvent.click(screen.getByRole('button', { name: 'Publish official results' }));
    expect(await screen.findByText('Results are not approved')).toBeVisible();
    fireEvent.click(screen.getByRole('button', { name: 'Publish official results' }));
    await waitFor(() => expect(screen.queryByText('Results are not approved')).toBeNull());
    expect(await screen.findByText('Publication command failed')).toBeVisible();
  });

  it('shows a successful command without a status as the fallback text and keeps the input', async () => {
    getStatus.mockResolvedValue(
      ok({ ...status, status: 'PROTEST_PENDING', preliminaryId: 'preliminary', canRegisterProtest: true }),
    );
    // A malformed success with no data must not discard the draft.
    vi.mocked(registerProtest, { partial: true }).mockResolvedValueOnce({ success: true });
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    fireEvent.change(await screen.findByLabelText('Result publication official'), {
      target: { value: 'RTS Officer' },
    });
    fireEvent.change(screen.getByLabelText('Score protest reference'), { target: { value: 'P-2' } });

    fireEvent.click(screen.getByRole('button', { name: 'Register' }));

    expect(await screen.findByText('Publication command failed')).toBeVisible();
    expect(screen.getByLabelText('Score protest reference')).toHaveValue('P-2');
  });
});

describe('Score protest deadline refresh', () => {
  const open: ResultPublicationStatusDto = {
    ...status,
    status: 'PROTEST_PENDING',
    publicationRevision: '1',
    preliminaryId: 'preliminary',
    publicationCurrent: true,
    canRegisterProtest: true,
    protestEndsAt: '2026-01-01T00:00:00.000Z',
  };
  const closed = { ...open, canRegisterProtest: false };
  const pending = () => {
    let resolve!: (value: Awaited<ReturnType<typeof getStatus>>) => void;
    getStatus.mockReturnValueOnce(new Promise((settle) => (resolve = settle)));
    return resolve;
  };

  it('reloads the status when the registration window ends and shows the closed window', async () => {
    getStatus.mockReset();
    getStatus.mockResolvedValueOnce(ok({ ...open, protestEndsAt: new Date(Date.now() + 300).toISOString() }));
    getStatus.mockResolvedValue(ok(closed));
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    expect(await screen.findByLabelText('Score protest reference')).toBeVisible();
    expect(getStatus).toHaveBeenCalledTimes(1);
    expect(await screen.findByText('The score protest registration window is closed.')).toBeVisible();
    expect(getStatus).toHaveBeenCalledTimes(2);
    expect(getStatus).toHaveBeenLastCalledWith({ eventId: 'event', resultScope: 'QUALIFICATION' });
  });

  it('shows the loading line during the refresh and keeps the reviewed status when the journal changed', async () => {
    getStatus.mockReset();
    getStatus.mockResolvedValueOnce(ok(open));
    const respond = pending();
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    await waitFor(() => expect(getStatus).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Loading publication status…')).toBeVisible();
    respond(ok({ ...closed, publicationRevision: '2' }));
    expect(await screen.findByLabelText('Score protest reference')).toBeVisible();
    expect(screen.queryByText('The score protest registration window is closed.')).toBeNull();
    expect(getStatus).toHaveBeenCalledTimes(2);
  });

  it('keeps the reviewed status when the result list changed by the deadline', async () => {
    getStatus.mockReset();
    getStatus.mockResolvedValueOnce(ok(open));
    const respond = pending();
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    await waitFor(() => expect(getStatus).toHaveBeenCalledTimes(2));
    expect(screen.getByText('Loading publication status…')).toBeVisible();
    respond(ok({ ...closed, currentSnapshotRevision: 'b'.repeat(64) }));
    expect(await screen.findByLabelText('Score protest reference')).toBeVisible();
    expect(screen.queryByText('The score protest registration window is closed.')).toBeNull();
  });

  it('shows a failed refresh as the fallback text above the kept status', async () => {
    getStatus.mockReset();
    getStatus.mockResolvedValueOnce(ok(open));
    getStatus.mockRejectedValueOnce('offline');
    render(<ResultPublicationPanel eventId="event" onClose={() => undefined} />);
    expect(await screen.findByText('Failed to load result publication status')).toBeVisible();
    expect(screen.getByLabelText('Score protest reference')).toBeVisible();
    expect(getStatus).toHaveBeenCalledTimes(2);
  });
});
