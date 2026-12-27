// SPDX-License-Identifier: Apache-2.0
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';

import { TimedTargetOverlay } from '@/renderer/presentation/components/TimedTargetOverlay';
import { useTimedTargetSequence } from '@/renderer/presentation/hooks/useTimedTargetSequence';
import { timedTargetService } from '@/renderer/services/timedTargetService';
import type { TimedTargetStateDto } from '@/shared/ipc/contracts';

import { emit } from '../../../../helpers/mockElectronAPI';

vi.mock('@/renderer/services/timedTargetService', () => ({
  timedTargetService: { getState: vi.fn(), cancel: vi.fn() },
}));

const firing: TimedTargetStateDto = {
  sequenceId: '11111111-1111-4111-8111-111111111111',
  competitionId: '22222222-2222-4222-8222-222222222222',
  programId: 'P25_MATCH_RAPID_8',
  programLabel: 'Rapid fire 8 s',
  purpose: 'MATCH',
  stageIndex: 1,
  seriesIndex: 0,
  targetProfileId: 'ISSF_25M_RAPID_FIRE',
  ruleReference: '8.7.6',
  phase: 'FIRING',
  signal: 'GREEN',
  shotWindowOpen: true,
  exposureIndex: 0,
  exposureCount: 1,
  acceptedShotsInExposure: 0,
  loadAt: '2026-09-01T00:00:00.000Z',
  attentionAt: '2026-09-01T00:01:00.000Z',
  completesAt: '2026-09-01T00:01:15.000Z',
  nextLoadAllowedAt: '2026-09-01T00:02:00.000Z',
  nextTransitionAt: '2026-09-01T00:01:15.000Z',
  terminalReason: null,
};

const cancelled: TimedTargetStateDto = {
  ...firing,
  phase: 'CANCELLED',
  signal: 'RED',
  shotWindowOpen: false,
  exposureIndex: null,
  nextTransitionAt: null,
  terminalReason: 'Emergency local cancellation',
};

it.each(['query', 'event'])('shows time from the first %s after a minute of waiting', async (source) => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date('2026-09-01T00:00:07.000Z'));
    let resolveState!: (state: TimedTargetStateDto | null) => void;
    vi.mocked(timedTargetService.getState).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveState = resolve;
      }),
    );
    const { result, unmount } = renderHook(() => useTimedTargetSequence());
    await act(async () => {
      if (source === 'event') resolveState(null);
      await vi.advanceTimersByTimeAsync(60000);
    });
    await act(async () => {
      if (source === 'event') emit('timedTargetSequenceChanged', firing);
      else resolveState(firing);
    });
    expect(result.current.remaining).toBe(8000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(50);
    });
    expect(result.current.remaining).toBe(7950);
    unmount();
  } finally {
    vi.useRealTimers();
  }
});

it('keeps a sequence pushed while the initial query is still pending', async () => {
  let resolveState!: (state: TimedTargetStateDto | null) => void;
  vi.mocked(timedTargetService.getState).mockReturnValue(
    new Promise((resolve) => {
      resolveState = resolve;
    }),
  );
  const { result } = renderHook(() => useTimedTargetSequence());

  act(() => emit('timedTargetSequenceChanged', firing));
  await act(async () => resolveState(null));

  expect(result.current.sequence).toEqual(firing);
});

it('withdraws the fire instruction at the deadline and still permits emergency cancellation', async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(Date.parse(firing.nextTransitionAt!) - 125);
    vi.mocked(timedTargetService.getState).mockResolvedValue(firing);
    vi.mocked(timedTargetService.cancel).mockResolvedValue(cancelled);
    await act(async () => {
      render(<TimedTargetOverlay />);
    });
    expect(screen.getByText('GREEN — FIRE')).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(124));
    expect(screen.getByText('GREEN — FIRE')).toBeInTheDocument();
    expect(screen.getByText(/0\.1 s/)).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(1));
    expect(screen.queryByText('GREEN — FIRE')).not.toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('Awaiting current signal');

    vi.setSystemTime(Date.now() - 1000);
    await act(async () => vi.advanceTimersByTimeAsync(50));
    act(() => emit('timedTargetSequenceChanged', { ...firing, acceptedShotsInExposure: 1 }));
    expect(screen.queryByText('GREEN — FIRE')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel sequence' }));
    expect(timedTargetService.cancel).toHaveBeenCalledOnce();

    act(() =>
      emit('timedTargetSequenceChanged', {
        ...firing,
        phase: 'AFTER_TIME',
        signal: 'RED',
        nextTransitionAt: '2026-09-01T00:01:15.300Z',
        completesAt: '2026-09-01T00:01:15.300Z',
      }),
    );
    expect(screen.getByText('RED — recording after-time')).toBeInTheDocument();
    await act(async () => vi.advanceTimersByTimeAsync(250));
    expect(screen.getByRole('alert')).toHaveTextContent('Awaiting current signal');
  } finally {
    vi.useRealTimers();
  }
});

it.each([{ signal: 'RED' }, { shotWindowOpen: false }, { nextTransitionAt: null }] as const)(
  'withholds green for incomplete or contradictory firing telemetry %o',
  async (fields) => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(Date.parse(firing.nextTransitionAt!) - 1000);
      vi.mocked(timedTargetService.getState).mockResolvedValue({ ...firing, ...fields });
      await act(async () => {
        render(<TimedTargetOverlay />);
      });
      expect(screen.queryByText('GREEN — FIRE')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent('Awaiting current signal');
    } finally {
      vi.useRealTimers();
    }
  },
);

it('shows no sequence when the initial query fails', async () => {
  vi.mocked(timedTargetService.getState).mockRejectedValue(new Error('Main process is restarting'));
  const { result } = renderHook(() => useTimedTargetSequence());

  await act(async () => {});

  expect(result.current.sequence).toBeNull();
  expect(result.current.remaining).toBeNull();
  expect(result.current.cancelError).toBeNull();
});

it('cancels the running sequence for an emergency and clears the failure on the next state', async () => {
  vi.mocked(timedTargetService.getState).mockResolvedValue(firing);
  vi.mocked(timedTargetService.cancel).mockRejectedValue(new Error('The sequence already completed'));
  const { result } = renderHook(() => useTimedTargetSequence());
  await act(async () => {});
  expect(result.current.sequence).toEqual(firing);

  await act(async () => result.current.cancel());

  expect(timedTargetService.cancel).toHaveBeenCalledExactlyOnceWith({
    sequenceId: firing.sequenceId,
    reason: 'Emergency local cancellation',
  });
  expect(result.current.cancelError).toBe('The sequence already completed');

  act(() => emit('timedTargetSequenceChanged', cancelled));

  expect(result.current.cancelError).toBeNull();
  expect(result.current.sequence).toBeNull();
});

it('does not report a late cancellation failure against a different sequence', async () => {
  vi.mocked(timedTargetService.getState).mockResolvedValue(firing);
  let rejectCancel!: (error: Error) => void;
  vi.mocked(timedTargetService.cancel).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        rejectCancel = reject;
      }),
  );
  const { result } = renderHook(() => useTimedTargetSequence());
  await act(async () => {});
  act(() => result.current.cancel());
  const next = { ...firing, sequenceId: '33333333-3333-4333-8333-333333333333' };
  act(() => emit('timedTargetSequenceChanged', next));
  await act(async () => rejectCancel(new Error('Previous sequence has ended')));
  expect(result.current.sequence).toEqual(next);
  expect(result.current.cancelError).toBeNull();
});

it('does not cancel when no sequence is running', async () => {
  vi.mocked(timedTargetService.getState).mockResolvedValue(null);
  const { result } = renderHook(() => useTimedTargetSequence());
  await act(async () => {});

  act(() => result.current.cancel());

  expect(timedTargetService.cancel).not.toHaveBeenCalled();
});
