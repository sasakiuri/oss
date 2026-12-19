// SPDX-License-Identifier: MIT
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useCompetitionStateEvents } from '@/renderer/presentation/hooks/useCompetitionStateEvents';
import { localProgressControls } from '@/renderer/presentation/policies/localProgressControls';
import { retryAthleteTargetControl, selectAthleteTargetMode } from '@/renderer/presentation/stores/competitionSnapshot';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { competitionService } from '@/renderer/services/competitionService';
import type { CompetitionStateDto, ShotDto } from '@/shared/ipc/contracts';

import { emit, installMockElectronAPI, type MockedElectronAPI } from '../../../../helpers/mockElectronAPI';

vi.mock('@/renderer/services/competitionService', () => ({
  competitionService: { getCompetitionState: vi.fn(), setAthleteTargetMode: vi.fn() },
}));

const STANDALONE = { membership: { competitionId: null, revision: 0 }, hydrated: true, hydrationFailed: false };
const NOTICE = 'Extra shot nullified. Target reset to Sighting.';

function dto(overrides: Partial<CompetitionStateDto> = {}): CompetitionStateDto {
  return {
    id: 'comp-1',
    sessionId: 'session-1',
    phase: 'ACTIVE',
    currentStageIndex: 1,
    currentSeriesIndex: 2,
    seriesShotCount: 0,
    timer: { remainingSeconds: 600, totalSeconds: 1000, formattedRemaining: '10:00', isExpired: false },
    currentStageName: 'Match',
    scored: true,
    shotsPerSeries: 10,
    acc: 'DECIMAL',
    interruption: null,
    athleteTargetControl: {
      officialSighting: false,
      sightingAllowed: true,
      matchAllowed: true,
      matchUnavailableReason: null,
      selected: null,
      effective: 'MATCH',
    },
    effectiveMode: 'MATCH',
    ...overrides,
  };
}

function shot(id: number): ShotDto {
  return {
    id: `shot-${id}`,
    shotNumber: id,
    x: 0,
    y: 0,
    score: 100,
    innerTen: false,
    timestamp: '2026-10-29T00:00:00Z',
    mode: 'SIGHTING',
    isRecorded: false,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

let api: MockedElectronAPI;

beforeEach(() => {
  useCompetitionStore.getState().resetCompetition();
  useSessionStore.getState().resetSession();
  api = installMockElectronAPI();
  vi.mocked(competitionService.getCompetitionState).mockReset();
  vi.mocked(competitionService.setAthleteTargetMode).mockReset();
});

describe('useCompetitionStateEvents', () => {
  it('applies each announced state and stops when unmounted', () => {
    const { unmount } = renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    expect(useCompetitionStore.getState()).toMatchObject({
      competitionId: 'comp-1',
      phase: 'ACTIVE',
      stageIndex: 1,
      seriesIndex: 2,
      scored: true,
      targetControl: { status: 'loaded' },
    });
    unmount();
    expect(api.on.competitionStateChanged).toHaveBeenCalledTimes(1);
    act(() => emit('competitionStateChanged', dto({ phase: 'SERIES_COMPLETE' })));
    expect(useCompetitionStore.getState().phase).toBe('ACTIVE');
  });

  it('clears the clock for a new competition and keeps the ticked clock of the same one', () => {
    renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    useCompetitionStore.getState().updateTimer(321, 1000);
    useCompetitionStore.getState().setTimerExpired(true);
    act(() => emit('competitionStateChanged', dto({ phase: 'SERIES_COMPLETE' })));
    expect(useCompetitionStore.getState()).toMatchObject({ remainingSeconds: 321, isTimerExpired: true });
    act(() => emit('competitionStateChanged', dto({ phase: 'ACTIVE', currentSeriesIndex: 3 })));
    expect(useCompetitionStore.getState()).toMatchObject({ remainingSeconds: 321, isTimerExpired: false });
    act(() => emit('competitionStateChanged', dto({ id: 'comp-2', phase: 'IDLE' })));
    expect(useCompetitionStore.getState()).toMatchObject({ remainingSeconds: 0, totalSeconds: 0 });
  });

  it('ends the Director wait of a restarted Lane only when the competition moves', () => {
    useCompetitionStore
      .getState()
      .restore(
        dto({ phase: 'SERIES_COMPLETE', timer: { ...dto().timer, running: false }, athleteTargetControl: null }),
      );
    expect(useCompetitionStore.getState().waitingForDirector).toBe(true);
    renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto({ phase: 'SERIES_COMPLETE', athleteTargetControl: null })));
    expect(useCompetitionStore.getState().waitingForDirector).toBe(true);
    act(() => emit('competitionStateChanged', dto({ phase: 'ACTIVE', currentSeriesIndex: 3 })));
    expect(useCompetitionStore.getState().waitingForDirector).toBe(false);
  });

  it('starts a Preparation series at the next shot when a run starts or an unscored stage is entered', () => {
    renderHook(() => useCompetitionStateEvents());
    useSessionStore.getState().addShot(shot(1));
    act(() => emit('competitionStateChanged', dto({ phase: 'IDLE', currentStageIndex: 0, scored: false })));
    expect(useSessionStore.getState().currentSeriesStartIndex).toBe(0);
    act(() => emit('competitionStateChanged', dto({ phase: 'ACTIVE', currentStageIndex: 0, scored: false })));
    expect(useSessionStore.getState().currentSeriesStartIndex).toBe(1);

    useSessionStore.getState().addShot(shot(2));
    act(() => emit('competitionStateChanged', dto({ phase: 'ACTIVE', currentStageIndex: 0, scored: false })));
    act(() => emit('competitionStateChanged', dto({ phase: 'SERIES_COMPLETE', currentStageIndex: 1 })));
    expect(useSessionStore.getState().currentSeriesStartIndex).toBe(1);
    act(() => emit('competitionStateChanged', dto({ phase: 'STAGE_ENTERED', currentStageIndex: 2, scored: false })));
    expect(useSessionStore.getState().currentSeriesStartIndex).toBe(2);
  });

  it('clears the extra-shot notice on counted progress of the running series only', () => {
    renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    useSessionStore.setState({ nullificationMessage: NOTICE });
    act(() => emit('competitionStateChanged', dto({ athleteTargetControl: null })));
    act(() => emit('competitionStateChanged', dto({ id: 'other', seriesShotCount: 1 })));
    expect(useSessionStore.getState().nullificationMessage).toBe(NOTICE);
    act(() => emit('competitionStateChanged', dto({ id: 'comp-1' })));
    act(() => emit('competitionStateChanged', dto({ seriesShotCount: 1 })));
    expect(useSessionStore.getState().nullificationMessage).toBeNull();
    useSessionStore.setState({ nullificationMessage: NOTICE });
    act(() => emit('competitionStateChanged', dto({ phase: 'SERIES_COMPLETE', seriesShotCount: 10 })));
    expect(useSessionStore.getState().nullificationMessage).toBe(NOTICE);
  });
});

describe('competition state reads', () => {
  it('invalidates an active projection only for this competition or a failed lookup', () => {
    const { unmount } = renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    useCompetitionStore.getState().updateTimer(45, 60);
    const fail = (competitionId: string | null) =>
      act(() => emit('competitionStateUnavailable', { competitionId, activeSessionId: null }));
    fail('other');
    expect(useCompetitionStore.getState().targetControl.status).toBe('loaded');
    fail(null);
    expect(useCompetitionStore.getState()).toMatchObject({
      remainingSeconds: 45,
      stageIndex: 1,
      seriesIndex: 2,
      targetControl: { status: 'unavailable', retryCompetitionId: 'comp-1' },
    });
    act(() => emit('competitionStateChanged', dto()));
    unmount();
    fail('comp-1');
    expect(useCompetitionStore.getState().targetControl.status).toBe('loaded');
  });
  it('can retry a new active run for this session before its first projection arrives', async () => {
    renderHook(() => useCompetitionStateEvents());
    useSessionStore.setState({ currentSessionId: 'session-1' });
    act(() => emit('competitionStateUnavailable', { competitionId: 'comp-1', activeSessionId: 'session-1' }));
    vi.mocked(competitionService.getCompetitionState).mockResolvedValueOnce(dto());
    await act(async () => retryAthleteTargetControl());
    expect(competitionService.getCompetitionState).toHaveBeenCalledExactlyOnceWith({ competitionId: 'comp-1' });
    expect(useCompetitionStore.getState()).toMatchObject({
      phase: 'ACTIVE',
      competitionId: 'comp-1',
      targetControl: { status: 'loaded' },
    });
  });
  it('retries an unloaded running series, showing it as loading and dropping a reply older than an announcement', async () => {
    renderHook(() => useCompetitionStateEvents());
    useCompetitionStore.setState({
      competitionId: 'comp-1',
      phase: 'ACTIVE',
      targetControl: { status: 'unavailable', retryCompetitionId: null },
    });
    const reply = deferred<CompetitionStateDto>();
    vi.mocked(competitionService.getCompetitionState).mockReturnValueOnce(reply.promise);
    const retry = retryAthleteTargetControl();
    expect(useCompetitionStore.getState().targetControl.status).toBe('loading');
    await retryAthleteTargetControl();
    expect(competitionService.getCompetitionState).toHaveBeenCalledTimes(1);
    act(() => emit('competitionStateChanged', dto({ seriesShotCount: 4 })));
    await act(async () => {
      reply.resolve(dto({ seriesShotCount: 3 }));
      await retry;
    });
    expect(useCompetitionStore.getState()).toMatchObject({ seriesShotCount: 4, targetControl: { status: 'loaded' } });
  });

  it('keeps failed controls unavailable after a failed retry until main announces the state', async () => {
    renderHook(() => useCompetitionStateEvents());
    useCompetitionStore.setState({
      competitionId: 'comp-1',
      phase: 'ACTIVE',
      targetControl: { status: 'unavailable', retryCompetitionId: null },
    });
    vi.mocked(competitionService.getCompetitionState).mockRejectedValueOnce(new Error('unavailable'));
    await act(async () => {
      await retryAthleteTargetControl();
    });
    const competition = useCompetitionStore.getState();
    expect(competition.targetControl.status).not.toBe('loading');
    expect(localProgressControls(STANDALONE, 'sighting', competition)).toEqual({
      allowed: false,
      reason: 'Target controls are unavailable. Press either mode button to retry.',
    });
    act(() => emit('competitionStateChanged', dto()));
    expect(localProgressControls(STANDALONE, 'sighting', useCompetitionStore.getState()).allowed).toBe(true);
  });

  it('selects the athlete mode at the running position and clears the reset notice while the position holds', async () => {
    renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    useSessionStore.setState({ nullificationMessage: NOTICE, targetResetError: 'reset failed' });
    vi.mocked(competitionService.setAthleteTargetMode).mockResolvedValue(dto());
    await act(async () => {
      await selectAthleteTargetMode('SIGHTING');
    });
    expect(competitionService.setAthleteTargetMode).toHaveBeenCalledWith({
      competitionId: 'comp-1',
      stageIndex: 1,
      seriesIndex: 2,
      mode: 'SIGHTING',
    });
    expect(useSessionStore.getState()).toMatchObject({ nullificationMessage: null, targetResetError: null });

    const answer = deferred<CompetitionStateDto>();
    vi.mocked(competitionService.setAthleteTargetMode).mockReturnValueOnce(answer.promise);
    useSessionStore.setState({ nullificationMessage: NOTICE });
    const selection = selectAthleteTargetMode('MATCH');
    act(() =>
      emit(
        'competitionStateChanged',
        dto({ phase: 'SERIES_COMPLETE', currentSeriesIndex: 3, athleteTargetControl: null }),
      ),
    );
    await act(async () => {
      answer.resolve(dto());
      await selection;
    });
    expect(useSessionStore.getState().nullificationMessage).toBe(NOTICE);
  });

  it('applies the selection answer unless main announced a newer state meanwhile', async () => {
    renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    const sighting = dto({
      athleteTargetControl: { ...dto().athleteTargetControl!, selected: 'SIGHTING', effective: 'SIGHTING' },
    });
    vi.mocked(competitionService.setAthleteTargetMode).mockResolvedValueOnce(sighting);
    await act(async () => {
      await selectAthleteTargetMode('SIGHTING');
    });
    expect(useCompetitionStore.getState().targetControl.value?.effective).toBe('SIGHTING');

    const answer = deferred<CompetitionStateDto>();
    vi.mocked(competitionService.setAthleteTargetMode).mockReturnValueOnce(answer.promise);
    const selection = selectAthleteTargetMode('MATCH');
    act(() => emit('competitionStateChanged', dto({ seriesShotCount: 1 })));
    await act(async () => {
      answer.resolve(dto({ seriesShotCount: 0 }));
      await selection;
    });
    expect(useCompetitionStore.getState().seriesShotCount).toBe(1);
  });

  it('drops stale permissions if both the selection and the follow-up read fail', async () => {
    renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    vi.mocked(competitionService.setAthleteTargetMode).mockRejectedValueOnce(new Error('refused'));
    vi.mocked(competitionService.getCompetitionState).mockRejectedValueOnce(new Error('read failed'));
    await act(async () => selectAthleteTargetMode('SIGHTING'));
    expect(useCompetitionStore.getState()).toMatchObject({
      targetControl: { status: 'unavailable', retryCompetitionId: 'comp-1' },
    });
    vi.mocked(competitionService.getCompetitionState).mockResolvedValueOnce(dto({ athleteTargetControl: null }));
    await act(async () => retryAthleteTargetControl());
    expect(useCompetitionStore.getState()).toMatchObject({
      targetControl: { status: 'loaded', value: null },
    });
  });

  it.each(['new state', 'unsubscribe'])('ignores a stale refusal after %s', async (reason) => {
    const { unmount } = renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    const answer = deferred<CompetitionStateDto>();
    vi.mocked(competitionService.setAthleteTargetMode).mockReturnValueOnce(answer.promise);
    const pending = selectAthleteTargetMode('MATCH');
    if (reason === 'unsubscribe') unmount();
    else act(() => emit('competitionStateChanged', dto({ seriesShotCount: 5 })));
    await act(async () => {
      answer.reject(new Error('refused'));
      await pending;
    });
    expect(competitionService.getCompetitionState).not.toHaveBeenCalled();
    expect(useCompetitionStore.getState().targetControl.status).toBe('loaded');
  });

  it('reads the state again after a refused selection, since the series may have moved on', async () => {
    renderHook(() => useCompetitionStateEvents());
    act(() => emit('competitionStateChanged', dto()));
    vi.mocked(competitionService.setAthleteTargetMode).mockRejectedValueOnce(new Error('ATHLETE_SIGHTING_CLOSED'));
    const closed = dto({
      seriesShotCount: 1,
      athleteTargetControl: { ...dto().athleteTargetControl!, sightingAllowed: false },
    });
    vi.mocked(competitionService.getCompetitionState).mockResolvedValue(closed);
    await act(async () => {
      await selectAthleteTargetMode('SIGHTING');
    });
    expect(useCompetitionStore.getState().targetControl.value).toMatchObject({ sightingAllowed: false });
    expect(useCompetitionStore.getState().targetControl.status).not.toBe('loading');
  });

  it('drops a reply that arrives after the subscription ended', async () => {
    const { unmount } = renderHook(() => useCompetitionStateEvents());
    useCompetitionStore.setState({
      competitionId: 'comp-1',
      phase: 'ACTIVE',
      targetControl: { status: 'unavailable', retryCompetitionId: null },
    });
    const reply = deferred<CompetitionStateDto>();
    vi.mocked(competitionService.getCompetitionState).mockReturnValueOnce(reply.promise);
    const retry = retryAthleteTargetControl();
    unmount();
    await act(async () => {
      reply.resolve(dto());
      await retry;
    });
    expect(useCompetitionStore.getState()).toMatchObject({
      targetControl: { status: 'unavailable', retryCompetitionId: null },
    });
  });
});
