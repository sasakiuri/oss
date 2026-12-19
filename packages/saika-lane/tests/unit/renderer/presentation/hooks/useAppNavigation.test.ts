// SPDX-License-Identifier: MIT
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { useAppNavigation } from '@/renderer/presentation/hooks/useAppNavigation';
import { useSessionEvents } from '@/renderer/presentation/hooks/useSessionEvents';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import type { CompetitionStateDto, StartupStateDto } from '@/shared/ipc/contracts';

import { createMockElectronAPI, emit } from '../../../../helpers/mockElectronAPI';

const ready: StartupStateDto = {
  status: 'READY',
  error: null,
  competitionId: 'saved',
  sessionId: 'session',
  currentSeriesStartIndex: 10,
  canFinish: true,
};
let api: ReturnType<typeof createMockElectronAPI>;
const data = <T>(value: T) => ({ success: true as const, data: value });
const competition = {
  id: 'saved',
  sessionId: 'session',
  phase: 'SERIES_COMPLETE',
  currentStageIndex: 1,
  currentSeriesIndex: 0,
  currentStageName: 'Match',
  scored: true,
  seriesShotCount: 10,
  shotsPerSeries: 10,
  acc: 'RING',
  athleteTargetControl: null,
  effectiveMode: 'MATCH',
  interruption: {
    status: 'PAUSED',
    interruptionId: 'hold',
    remainingSeconds: 4000,
    unlimitedSightingShots: false,
    restartHold: true,
  },
  timer: { remainingSeconds: 4000, totalSeconds: 4500, formattedRemaining: '66:40', isExpired: false },
} satisfies CompetitionStateDto;

beforeEach(() => {
  vi.useFakeTimers();
  useSessionStore.getState().resetSession();
  useCompetitionStore.getState().resetCompetition();
  api = createMockElectronAPI();
  window.electronAPI = api;
  api.startup.getStartupState.mockResolvedValue(data(ready));
  api.startup.retryStartup.mockResolvedValue(data(ready));
  api.competition.getCompetitionState.mockResolvedValue(data(competition));
  api.session.getShotHistory.mockResolvedValue(
    data({ sessionId: 'session', discipline: 'AIR_RIFLE_10M', shots: [], nullifiedExtras: [] }),
  );
});
afterEach(() => vi.useRealTimers());

it('keeps the minimum splash and hydrates the saved position without creating a run', async () => {
  const { result } = renderHook(() => useAppNavigation());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1999);
  });
  expect(result.current.screen).toBe('splash');
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(result.current.screen).toBe('main');
  expect(useCompetitionStore.getState()).toMatchObject({
    competitionId: 'saved',
    phase: 'SERIES_COMPLETE',
    stageIndex: 1,
    acc: 'RING',
    interruption: { status: 'PAUSED' },
  });
  expect(useSessionStore.getState()).toMatchObject({
    currentSessionId: 'session',
    discipline: 'AIR_RIFLE_10M',
    currentSeriesStartIndex: 10,
  });
  expect(api.competition.startCompetition).not.toHaveBeenCalled();
});

it("restores the session mode main records the next shot in, also during an official sighting's resume", async () => {
  api.competition.getCompetitionState.mockResolvedValue(
    data({
      ...competition,
      phase: 'ACTIVE',
      effectiveMode: 'SIGHTING',
      interruption: { ...competition.interruption, status: 'RESUME_PENDING', unlimitedSightingShots: true },
    }),
  );
  renderHook(() => useAppNavigation());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(useSessionStore.getState().mode).toBe('SIGHTING');
});

it('waits for main readiness even after two seconds', async () => {
  let resolve!: (value: Awaited<ReturnType<typeof api.startup.getStartupState>>) => void;
  api.startup.getStartupState.mockImplementation(
    () =>
      new Promise((done) => {
        resolve = done;
      }),
  );
  const { result } = renderHook(() => useAppNavigation());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(result.current.screen).toBe('splash');
  await act(async () => {
    resolve(data(ready));
  });
  expect(result.current.screen).toBe('main');
});

it.each([false, true])(
  'hydrates Director waiting from the actual clock between series (running=%s)',
  async (running) => {
    api.competition.getCompetitionState.mockResolvedValue(
      data({ ...competition, interruption: null, timer: { ...competition.timer, running } }),
    );
    renderHook(() => useAppNavigation());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(useCompetitionStore.getState().waitingForDirector).toBe(!running);
  },
);

it('subscribes before queries and re-queries once when a competition state races hydration', async () => {
  let competitionStateChanged!: () => void;
  api.on.competitionStateChanged.mockImplementation((listener) => {
    competitionStateChanged = () => listener(competition);
    return vi.fn();
  });
  api.competition.getCompetitionState
    .mockImplementationOnce(async () => {
      competitionStateChanged();
      return data(competition);
    })
    .mockResolvedValue(data({ ...competition, phase: 'STAGE_ENTERED' }));
  const { result } = renderHook(() => useAppNavigation());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(result.current.screen).toBe('main');
  expect(api.competition.getCompetitionState).toHaveBeenCalledTimes(2);
  expect(useCompetitionStore.getState().phase).toBe('STAGE_ENTERED');
  expect(api.on.competitionStateChanged.mock.invocationCallOrder[0]).toBeLessThan(
    api.startup.getStartupState.mock.invocationCallOrder[0]!,
  );
});

it('shows ERROR and retries using main rather than renderer creation', async () => {
  api.startup.getStartupState.mockResolvedValue(
    data({ ...ready, status: 'ERROR', error: 'membership mismatch', canFinish: false }),
  );
  const { result } = renderHook(() => useAppNavigation());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(result.current.screen).toBe('recovery');
  await act(async () => {
    await result.current.retry();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(result.current.screen).toBe('main');
  expect(api.startup.retryStartup).toHaveBeenCalledTimes(1);
  expect(api.competition.startCompetition).not.toHaveBeenCalled();
});

it.each(['success', 'failure'])(
  'drops a second stale %s and restores the newest run after repeated notifications',
  async (outcome) => {
    const next = { ...competition, phase: 'STAGE_ENTERED' as const };
    const newest = { ...competition, phase: 'ACTIVE' as const };
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    api.competition.getCompetitionState
      .mockImplementationOnce(async () => {
        emit('competitionStateChanged', next);
        return data(competition);
      })
      .mockResolvedValueOnce(data(next))
      .mockResolvedValue(data(newest));
    const history = { sessionId: 'session', discipline: 'AIR_RIFLE_10M' as const, shots: [], nullifiedExtras: [] };
    api.session.getShotHistory.mockResolvedValueOnce(data(history)).mockImplementationOnce(async () => {
      await pending;
      if (outcome === 'failure') throw new Error('Session replaced');
      return data(history);
    });
    const { result } = renderHook(() => useAppNavigation());
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(api.competition.getCompetitionState).toHaveBeenCalledTimes(2);
    expect(result.current.screen).toBe('splash');
    await act(async () => {
      emit('competitionStateChanged', newest);
      finish();
    });
    expect(result.current.screen).toBe('main');
    expect(useCompetitionStore.getState().phase).toBe('ACTIVE');
    expect(api.startup.getStartupState).toHaveBeenCalledTimes(3);
    expect(api.startup.retryStartup).not.toHaveBeenCalled();
  },
);

it('shows recovery when the saved session cannot be loaded', async () => {
  api.session.getShotHistory.mockRejectedValue(new Error('Missing session'));
  const { result } = renderHook(() => useAppNavigation());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(result.current.screen).toBe('recovery');
  expect(api.startup.getStartupState).toHaveBeenCalledTimes(1);
});

it('restores the saved run with live subscriptions and reads the next session on its start', async () => {
  const releaseStartupWatcher = vi.fn();
  api.on.shotRecorded.mockReturnValue(releaseStartupWatcher);
  const { result } = renderHook(() => {
    useSessionEvents();
    return useAppNavigation();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1999);
  });
  expect(result.current.screen).toBe('splash');
  expect(useSessionStore.getState().currentSessionId).toBe('session');
  expect(api.session.getShotHistory).toHaveBeenCalledTimes(1);
  expect(releaseStartupWatcher).toHaveBeenCalledTimes(1);
  expect(api.session.getShotHistory).toHaveBeenCalledWith({ sessionId: 'session' });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
  expect(result.current.screen).toBe('main');
  api.session.getShotHistory.mockResolvedValue(
    data({ sessionId: 'reserve', discipline: 'AIR_RIFLE_10M', shots: [], nullifiedExtras: [] }),
  );
  await act(async () => {
    emit('sessionStarted', { sessionId: 'reserve', discipline: 'AIR_RIFLE_10M' });
  });
  expect(useSessionStore.getState().currentSessionId).toBe('reserve');
  expect(api.session.getShotHistory).toHaveBeenLastCalledWith({ sessionId: 'reserve' });
});
