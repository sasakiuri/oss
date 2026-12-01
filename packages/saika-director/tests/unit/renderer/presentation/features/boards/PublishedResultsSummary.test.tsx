import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { PublishedResultsSummary } from '@/renderer/presentation/features/boards/PublishedResultsSummary';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

const { getBoardSnapshot } = vi.hoisted(() => ({ getBoardSnapshot: vi.fn() }));
vi.mock('@/renderer/services', () => ({ resultPublicationService: { getBoardSnapshot } }));

function response(patch: Partial<ResultBoardSnapshotDto> = {}) {
  return ok({
    eventId: 'event',
    resultScope: 'QUALIFICATION' as const,
    snapshotRevision: 'a'.repeat(64),
    checkedAt: '2026-09-09T03:00:00.000Z',
    state: 'OFFICIAL' as const,
    postedAt: '2026-09-09T01:00:00.000Z',
    protestEndsAt: '2026-09-09T01:10:00.000Z',
    results: [
      {
        resultId: 'result',
        rank: 1,
        playerName: 'Athlete',
        affiliation: 'Team',
        totalScore: 625.4,
        entryStatus: 'COMPETING' as const,
        classificationCode: null,
      },
    ],
    ...patch,
  });
}
async function flush() {
  await act(async () => {});
}
beforeEach(() => {
  vi.useFakeTimers();
  getBoardSnapshot.mockReset();
  getBoardSnapshot.mockResolvedValue(response());
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PublishedResultsSummary', () => {
  it.each(['DNS', 'DSQ', 'DQB'] as const)(
    'withholds the public score for an entry classified %s',
    async (entryStatus) => {
      getBoardSnapshot.mockResolvedValue(
        response({ results: [{ ...response().data.results[0]!, rank: 0, entryStatus }] }),
      );
      render(<PublishedResultsSummary eventId="event" resultScope="QUALIFICATION" />);
      await flush();
      expect(screen.getByText(entryStatus)).toBeInTheDocument();
      expect(screen.queryByText('625.4')).not.toBeInTheDocument();
      expect(screen.getByText('—')).toBeInTheDocument();
    },
  );

  it.each(['RPO', 'MQS', 'OOC'] as const)(
    'displays %s instead of a rank and retains its recorded score',
    async (entryStatus) => {
      getBoardSnapshot.mockResolvedValue(
        response({ results: [{ ...response().data.results[0]!, rank: 0, entryStatus }] }),
      );
      render(<PublishedResultsSummary eventId="event" resultScope="QUALIFICATION" />);
      await flush();
      expect(screen.getByText(entryStatus)).toBeInTheDocument();
      expect(screen.getByText('625.4')).toBeInTheDocument();
    },
  );

  it('shows the pending protest alongside the unresolved posting deadline', async () => {
    getBoardSnapshot.mockResolvedValue(
      response({ state: 'DEADLINE_REVIEW', protestEndsAt: null, protestPending: true }),
    );
    render(<PublishedResultsSummary eventId="event" resultScope="QUALIFICATION" />);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent(
      'Preliminary · Protest deadline under review · Protest pending',
    );
    expect(screen.queryByText(/Protest deadline:/)).toBeNull();
  });

  it('updates publication state together with scores and removes obsolete deadlines', async () => {
    render(<PublishedResultsSummary eventId="event" resultScope="QUALIFICATION" />);
    await flush();
    expect(screen.getByRole('status')).toHaveTextContent('Official');
    expect(screen.getByText('625.4')).toBeInTheDocument();
    expect(screen.getByText(/Protest deadline:/)).toBeInTheDocument();
    getBoardSnapshot.mockResolvedValue(
      response({
        state: 'REVIEW_REQUIRED',
        protestEndsAt: null,
        postedAt: null,
        results: [{ ...response().data.results[0]!, totalScore: 623.4 }],
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Publication review required');
    expect(screen.getByText('623.4')).toBeInTheDocument();
    expect(screen.queryByText('625.4')).not.toBeInTheDocument();
    expect(screen.queryByText(/Protest deadline:/)).not.toBeInTheDocument();
  });

  it('withdraws the official label on failure while retaining the last rows, then recovers', async () => {
    render(<PublishedResultsSummary eventId="event" resultScope="QUALIFICATION" />);
    await flush();
    const firstRevision = response().data.snapshotRevision;
    expect(screen.getByText(firstRevision)).toBeVisible();
    getBoardSnapshot.mockRejectedValue(new Error('Offline'));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('Publication status unconfirmed');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByText('625.4')).toBeInTheDocument();
    expect(screen.queryByText(/Protest deadline:/)).not.toBeInTheDocument();
    expect(screen.getByText(firstRevision)).toBeVisible();
    expect(screen.getByText(/Last successful update/).querySelector('time')).toHaveAttribute(
      'datetime',
      response().data.checkedAt,
    );
    const nextRevision = 'b'.repeat(64);
    getBoardSnapshot.mockResolvedValue(
      response({ snapshotRevision: nextRevision, checkedAt: '2026-09-10T03:00:00.000Z' }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByRole('status')).toHaveTextContent('Official');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText(firstRevision)).toBeNull();
    expect(screen.getByText(nextRevision)).toBeVisible();
    expect(screen.getByText(/Updated/).querySelector('time')).toHaveAttribute('datetime', '2026-09-10T03:00:00.000Z');
  });

  it('times out a stalled update and ignores its later response', async () => {
    render(<PublishedResultsSummary eventId="event" resultScope="QUALIFICATION" />);
    await flush();
    let resolve!: (result: ReturnType<typeof response>) => void;
    getBoardSnapshot.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(12_000);
    });
    expect(screen.getByRole('alert')).toHaveTextContent('timed out');
    await act(async () => {
      resolve(response());
    });
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('discards an in-flight response after switching events', async () => {
    let resolve!: (result: ReturnType<typeof response>) => void;
    getBoardSnapshot.mockReturnValueOnce(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const view = render(<PublishedResultsSummary eventId="event" resultScope="QUALIFICATION" />);
    getBoardSnapshot.mockResolvedValue(
      response({
        eventId: 'next',
        resultScope: 'FINAL',
        state: 'FINAL',
        protestEndsAt: null,
        results: [{ ...response().data.results[0]!, playerName: 'Next athlete' }],
      }),
    );
    view.rerender(<PublishedResultsSummary eventId="next" resultScope="FINAL" />);
    await flush();
    await act(async () => {
      resolve(response());
    });
    expect(screen.getByRole('status')).toHaveTextContent('RESULTS ARE FINAL');
    expect(screen.getByText('Next athlete')).toBeInTheDocument();
    expect(screen.queryByText('Athlete')).not.toBeInTheDocument();
    expect(screen.queryByText(/Protest deadline:/)).not.toBeInTheDocument();
  });

  it('shows each failed update as its message, and a failure that is not an error as text', async () => {
    getBoardSnapshot.mockResolvedValueOnce(fail('Results are unavailable'));
    render(<PublishedResultsSummary eventId="event" resultScope="QUALIFICATION" />);
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent(
      /^Updates unavailable · Publication status unconfirmedResults are unavailable$/,
    );
    expect(screen.getByText('Results are unavailable')).toBeInTheDocument();

    getBoardSnapshot.mockResolvedValueOnce(response({ eventId: 'other' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText('The results update belongs to another event')).toBeInTheDocument();

    getBoardSnapshot.mockRejectedValueOnce('offline');
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(screen.getByText('offline')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });
});
