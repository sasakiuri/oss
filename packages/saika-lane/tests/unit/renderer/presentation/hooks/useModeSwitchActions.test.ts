// SPDX-License-Identifier: MIT
import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppKeyboardShortcuts } from '@/renderer/presentation/hooks/useAppKeyboardShortcuts';
import { useModeSwitchActions } from '@/renderer/presentation/hooks/useModeSwitchActions';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import type { ShotDto } from '@/shared/ipc/contracts';

const mockSwitchMode = vi.fn().mockResolvedValue(undefined);
const mockStartStage = vi.fn().mockResolvedValue({ sessionId: 'session-1' });
const mockStartNextSeries = vi.fn().mockResolvedValue(undefined);
const mockAdvanceStage = vi.fn().mockResolvedValue(undefined);
const mockEndStage = vi.fn().mockResolvedValue(undefined);

// The service mocks record only the mode or the competition ID the actions pass.
vi.mock('@/renderer/services/sessionService', () => ({
  sessionService: { switchMode: ({ mode }: { mode: string }) => mockSwitchMode(mode) },
}));

vi.mock('@/renderer/services/competitionService', () => ({
  competitionService: {
    startStage: ({ competitionId }: { competitionId: string }) => mockStartStage(competitionId),
    startNextSeries: ({ competitionId }: { competitionId: string }) => mockStartNextSeries(competitionId),
    advanceStage: ({ competitionId }: { competitionId: string }) => mockAdvanceStage(competitionId),
    endStage: ({ competitionId }: { competitionId: string }) => mockEndStage(competitionId),
  },
}));

function setCompetitionState(overrides: Partial<{ competitionId: string | null; phase: string; scored: boolean }>) {
  const state = useCompetitionStore.getState();
  useCompetitionStore.setState({
    competitionId: overrides.competitionId === undefined ? state.competitionId : overrides.competitionId,
    ...(overrides.phase !== undefined || overrides.scored !== undefined
      ? {
          phase: (overrides.phase ?? state.phase) as 'IDLE',
          stageIndex: 0,
          seriesIndex: 0,
          scored: overrides.scored ?? false,
        }
      : {}),
    targetControl: { status: 'loaded', value: null },
  });
}

describe('useModeSwitchActions (3-button model)', () => {
  beforeEach(() => {
    useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
    vi.clearAllMocks();
    useCompetitionStore.getState().resetCompetition();
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setSessionId('session-1');
  });

  describe('handlePreparationClick', () => {
    it('calls startStage during competition', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handlePreparationClick();
      });

      expect(mockStartStage).toHaveBeenCalledWith('comp-1');
      expect(mockSwitchMode).not.toHaveBeenCalled();
      expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([0]);
    });

    it('calls switchMode("SIGHTING") when not in competition', async () => {
      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handlePreparationClick();
      });

      expect(mockSwitchMode).toHaveBeenCalledWith('SIGHTING');
      expect(mockStartStage).not.toHaveBeenCalled();
      expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([0]);
    });

    it('does nothing after the competition finished, like the disabled button', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'FINISHED' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handlePreparationClick();
      });

      expect(mockSwitchMode).not.toHaveBeenCalled();
      expect(mockStartStage).not.toHaveBeenCalled();
      expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([]);
    });

    it('does not throw when startStage fails', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE' });
      mockStartStage.mockRejectedValueOnce(new Error('fail'));

      const { result } = renderHook(() => useModeSwitchActions());

      await expect(
        act(async () => {
          await result.current.handlePreparationClick();
        }),
      ).resolves.not.toThrow();
      expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([]);
    });

    it('reports a failed Preparation and clears the report on the next attempt', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE' });
      mockStartStage.mockRejectedValueOnce(new Error('Restore or finish the saved run before starting again.'));
      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handlePreparationClick();
      });
      expect(result.current.progressError).toBe('Restore or finish the saved run before starting again.');

      await act(async () => {
        await result.current.handlePreparationClick();
      });
      expect(result.current.progressError).toBeNull();
    });
  });

  describe('handleMatchClick', () => {
    it('calls startNextSeries when phase is SERIES_COMPLETE', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'SERIES_COMPLETE' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleMatchClick();
      });

      expect(mockStartNextSeries).toHaveBeenCalledWith('comp-1');
    });

    it('calls startNextSeries when phase is SERIES_ENTERED', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'SERIES_ENTERED' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleMatchClick();
      });

      expect(mockStartNextSeries).toHaveBeenCalledWith('comp-1');
    });

    it('calls startNextSeries when phase is STAGE_ENTERED', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'STAGE_ENTERED' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleMatchClick();
      });

      expect(mockStartNextSeries).toHaveBeenCalledWith('comp-1');
    });

    it('calls switchMode("MATCH") when not in competition', async () => {
      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleMatchClick();
      });

      expect(mockSwitchMode).toHaveBeenCalledWith('MATCH');
      expect(mockStartNextSeries).not.toHaveBeenCalled();
    });

    it('reports a failed Match series start', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'SERIES_COMPLETE' });
      mockStartNextSeries.mockRejectedValueOnce(new Error('An error occurred while starting the match series'));
      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleMatchClick();
      });

      expect(result.current.progressError).toBe('An error occurred while starting the match series');
    });

    it('calls endStage, advanceStage, startNextSeries in order when ACTIVE[!scored]', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: false });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleMatchClick();
      });

      expect(mockEndStage).toHaveBeenCalledWith('comp-1');
      expect(mockAdvanceStage).toHaveBeenCalledWith('comp-1');
      expect(mockStartNextSeries).toHaveBeenCalledWith('comp-1');

      // Verify call order
      const endStageOrder = mockEndStage.mock.invocationCallOrder[0]!;
      const advanceOrder = mockAdvanceStage.mock.invocationCallOrder[0]!;
      const startNextSeriesOrder = mockStartNextSeries.mock.invocationCallOrder[0]!;
      expect(endStageOrder).toBeLessThan(advanceOrder);
      expect(advanceOrder).toBeLessThan(startNextSeriesOrder);
    });

    it('does nothing when ACTIVE[scored]', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: true });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleMatchClick();
      });

      expect(mockStartNextSeries).not.toHaveBeenCalled();
      expect(mockEndStage).not.toHaveBeenCalled();
      expect(mockAdvanceStage).not.toHaveBeenCalled();
      expect(mockSwitchMode).not.toHaveBeenCalled();
    });

    it('does nothing after the competition finished, like the disabled button', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'FINISHED' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleMatchClick();
      });

      expect(mockSwitchMode).not.toHaveBeenCalled();
      expect(mockStartNextSeries).not.toHaveBeenCalled();
    });
  });

  describe('handleNextStageClick', () => {
    it('calls endStage when phase is ACTIVE + scored false', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: false });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleNextStageClick();
      });

      expect(mockEndStage).toHaveBeenCalledWith('comp-1');
    });

    it('calls advanceStage when phase is SERIES_COMPLETE', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'SERIES_COMPLETE' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleNextStageClick();
      });

      expect(mockAdvanceStage).toHaveBeenCalledWith('comp-1');
    });

    it('does nothing when not in competition', async () => {
      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleNextStageClick();
      });

      expect(mockEndStage).not.toHaveBeenCalled();
      expect(mockAdvanceStage).not.toHaveBeenCalled();
    });

    it('does nothing when phase is IDLE', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'IDLE' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleNextStageClick();
      });

      expect(mockEndStage).not.toHaveBeenCalled();
      expect(mockAdvanceStage).not.toHaveBeenCalled();
    });

    it('does nothing when phase is ACTIVE + scored true', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: true });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleNextStageClick();
      });

      expect(mockEndStage).not.toHaveBeenCalled();
      expect(mockAdvanceStage).not.toHaveBeenCalled();
    });

    it('does nothing when phase is FINISHED', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'FINISHED' });

      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleNextStageClick();
      });

      expect(mockEndStage).not.toHaveBeenCalled();
      expect(mockAdvanceStage).not.toHaveBeenCalled();
    });

    it('does not throw when endStage fails', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: false });
      mockEndStage.mockRejectedValueOnce(new Error('fail'));

      const { result } = renderHook(() => useModeSwitchActions());

      await expect(
        act(async () => {
          await result.current.handleNextStageClick();
        }),
      ).resolves.not.toThrow();
    });

    it('reports a failed Next Stage until it is dismissed', async () => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: false });
      mockEndStage.mockRejectedValueOnce(new Error('An error occurred while ending sighting'));
      const { result } = renderHook(() => useModeSwitchActions());

      await act(async () => {
        await result.current.handleNextStageClick();
      });
      expect(result.current.progressError).toBe('An error occurred while ending sighting');

      act(() => result.current.dismissProgressError());
      expect(result.current.progressError).toBeNull();
    });
  });
});

const shot: ShotDto = {
  id: 'shot-1',
  shotNumber: 1,
  seriesNumber: 0,
  x: 0,
  y: 0,
  score: 100,
  innerTen: false,
  timestamp: '2026-10-29T00:00:00Z',
  mode: 'SIGHTING',
  isRecorded: false,
};

describe('mode change confirmation rules', () => {
  beforeEach(() => {
    useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
    vi.clearAllMocks();
    useCompetitionStore.getState().resetCompetition();
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setSessionId('session-1');
  });

  it.each([
    {
      phase: 'ACTIVE',
      message: 'End this session and wait to start again? The current session will be saved as finished.',
    },
    ...['SERIES_COMPLETE', 'SERIES_ENTERED', 'STAGE_ENTERED'].map((phase) => ({
      phase,
      message: 'End this session and start the first stage again? The current session will be saved as finished.',
    })),
  ])('confirms Preparation in $phase with shots in an earlier series', async ({ phase, message }) => {
    setCompetitionState({ competitionId: 'comp-1', phase });
    useSessionStore.getState().addShot(shot);
    useSessionStore.getState().setCurrentSeriesStartIndex(1);
    const { result } = renderHook(() => useModeSwitchActions());

    await act(async () => {
      await result.current.handlePreparationClick();
    });
    expect(result.current.confirmation?.message).toBe(message);
    expect(mockStartStage).not.toHaveBeenCalled();
    expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([]);

    await act(async () => {
      await result.current.confirm();
    });
    expect(mockStartStage).toHaveBeenCalledExactlyOnceWith('comp-1');
    expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([1]);
    expect(result.current.confirmation).toBeNull();
  });

  it.each(['ACTIVE', 'SERIES_COMPLETE', 'SERIES_ENTERED', 'STAGE_ENTERED'])(
    'runs Preparation immediately in %s without shots',
    async (phase) => {
      setCompetitionState({ competitionId: 'comp-1', phase });
      const { result } = renderHook(() => useModeSwitchActions());
      await act(async () => {
        await result.current.handlePreparationClick();
      });
      expect(result.current.confirmation).toBeNull();
      expect(mockStartStage).toHaveBeenCalledExactlyOnceWith('comp-1');
    },
  );

  it('starts IDLE immediately even if the session contains shots', async () => {
    setCompetitionState({ competitionId: 'comp-1', phase: 'IDLE' });
    useSessionStore.getState().addShot(shot);
    const { result } = renderHook(() => useModeSwitchActions());
    await act(async () => {
      await result.current.handlePreparationClick();
    });
    expect(result.current.confirmation).toBeNull();
    expect(mockStartStage).toHaveBeenCalledExactlyOnceWith('comp-1');
  });

  it('confirms Match when ending preparation with shots', async () => {
    setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: false });
    useSessionStore.getState().addShot(shot);
    const { result } = renderHook(() => useModeSwitchActions());
    await act(async () => {
      await result.current.handleMatchClick();
    });
    expect(result.current.confirmation?.message).toBe('End preparation and start the match?');
    expect(mockEndStage).not.toHaveBeenCalled();
    await act(async () => {
      await result.current.confirm();
    });
    expect(mockEndStage).toHaveBeenCalledExactlyOnceWith('comp-1');
    expect(mockAdvanceStage).toHaveBeenCalledExactlyOnceWith('comp-1');
    expect(mockStartNextSeries).toHaveBeenCalledExactlyOnceWith('comp-1');
    expect(mockEndStage.mock.invocationCallOrder[0]).toBeLessThan(mockAdvanceStage.mock.invocationCallOrder[0]!);
    expect(mockAdvanceStage.mock.invocationCallOrder[0]).toBeLessThan(mockStartNextSeries.mock.invocationCallOrder[0]!);
  });

  it('starts Match immediately when only an earlier preparation has shots', async () => {
    setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: false });
    useSessionStore.getState().addShot(shot);
    useSessionStore.getState().setCurrentSeriesStartIndex(1);
    const { result } = renderHook(() => useModeSwitchActions());
    await act(async () => {
      await result.current.handleMatchClick();
    });
    expect(result.current.confirmation).toBeNull();
    expect(mockEndStage).toHaveBeenCalledExactlyOnceWith('comp-1');
  });

  it.each(['SERIES_COMPLETE', 'SERIES_ENTERED', 'STAGE_ENTERED'])(
    'starts the next series in %s without confirmation despite earlier shots',
    async (phase) => {
      setCompetitionState({ competitionId: 'comp-1', phase });
      useSessionStore.getState().addShot(shot);
      const { result } = renderHook(() => useModeSwitchActions());
      await act(async () => {
        await result.current.handleMatchClick();
      });
      expect(result.current.confirmation).toBeNull();
      expect(mockStartNextSeries).toHaveBeenCalledExactlyOnceWith('comp-1');
      expect(mockEndStage).not.toHaveBeenCalled();
    },
  );

  it.each([
    { phase: 'IDLE', scored: false },
    { phase: 'ACTIVE', scored: true },
  ])('leaves Match unchanged in $phase / scored=$scored with shots', async ({ phase, scored }) => {
    setCompetitionState({ competitionId: 'comp-1', phase, scored });
    useSessionStore.getState().addShot(shot);
    const { result } = renderHook(() => useModeSwitchActions());
    await act(async () => {
      await result.current.handleMatchClick();
    });
    expect(result.current.confirmation).toBeNull();
    expect(mockStartNextSeries).not.toHaveBeenCalled();
    expect(mockEndStage).not.toHaveBeenCalled();
    expect(mockSwitchMode).not.toHaveBeenCalled();
  });

  it.each(['handlePreparationClick', 'handleMatchClick'] as const)(
    '%s confirms only when the current series contains shots in the switchMode branch',
    async (action) => {
      useSessionStore.getState().addShot(shot);
      const { result } = renderHook(() => useModeSwitchActions());
      await act(async () => {
        await result.current[action]();
      });
      expect(result.current.confirmation?.message).toContain('Start a new');
      expect(mockSwitchMode).not.toHaveBeenCalled();
      act(() => {
        result.current.cancelConfirmation();
      });
      useSessionStore.getState().setCurrentSeriesStartIndex(1);
      await act(async () => {
        await result.current[action]();
      });
      expect(result.current.confirmation).toBeNull();
      expect(mockSwitchMode).toHaveBeenCalledExactlyOnceWith(
        action === 'handlePreparationClick' ? 'SIGHTING' : 'MATCH',
      );
    },
  );

  it.each(['handlePreparationClick', 'handleMatchClick'] as const)(
    '%s neither confirms nor switches the mode of a finished session',
    async (action) => {
      setCompetitionState({ competitionId: 'comp-1', phase: 'FINISHED' });
      useSessionStore.getState().addShot(shot);
      const { result } = renderHook(() => useModeSwitchActions());
      await act(async () => {
        await result.current[action]();
      });
      expect(result.current.confirmation).toBeNull();
      expect(result.current.progressError).toBeNull();
      expect(mockSwitchMode).not.toHaveBeenCalled();
      expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([]);
      expect(mockStartStage).not.toHaveBeenCalled();
      expect(mockEndStage).not.toHaveBeenCalled();
      expect(mockAdvanceStage).not.toHaveBeenCalled();
      expect(mockStartNextSeries).not.toHaveBeenCalled();
    },
  );

  it('rechecks state at confirmation before a render or effect can run', async () => {
    setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE' });
    useSessionStore.getState().addShot(shot);
    const { result } = renderHook(() => useModeSwitchActions());
    await act(async () => {
      await result.current.handlePreparationClick();
      useSessionStore.getState().setSessionId('session-2');
      await result.current.confirm();
    });
    expect(result.current.confirmation).toBeNull();
    expect(mockStartStage).not.toHaveBeenCalled();
  });
});

describe('Director local progress lock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCompetitionStore.getState().resetCompetition();
    useSessionStore.getState().resetSession();
    useSessionStore.getState().setSessionId('session-1');
    setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: false });
    useSessionStore.getState().addShot(shot);
    useDirectorMembershipStore.getState().beginHydration();
  });

  it.each(
    ['unknown', 'joined'].flatMap((status) =>
      [
        { phase: 'IDLE', scored: false },
        { phase: 'ACTIVE', scored: false },
        { phase: 'ACTIVE', scored: true },
        { phase: 'SERIES_COMPLETE', scored: true },
        { phase: 'SERIES_ENTERED', scored: true },
        { phase: 'STAGE_ENTERED', scored: true },
        { phase: 'FINISHED', scored: true },
        { phase: 'IDLE', scored: false, competitionId: null },
      ].map((state) => ({ status, ...state })),
    ),
  )(
    'consumes all progress keys without actions or dialogs while $status in $phase / scored=$scored',
    async ({ status, phase, scored, competitionId = 'comp-1' }) => {
      setCompetitionState({ competitionId, phase, scored });
      if (status === 'joined')
        useDirectorMembershipStore.getState().completeHydration({ competitionId: 'remote-1', revision: 1 });
      const onPrint = vi.fn();
      const onToggleFullscreen = vi.fn();
      const { result } = renderHook(() => {
        const actions = useModeSwitchActions();
        useAppKeyboardShortcuts({
          screen: 'main',
          onPreparationClick: actions.handlePreparationClick,
          onMatchClick: actions.handleMatchClick,
          onNextStageClick: actions.handleNextStageClick,
          onPrint,
          onToggleFullscreen,
        });
        return actions;
      });
      await act(async () => {
        for (const code of ['Numpad1', 'Numpad2', 'Numpad3']) {
          const event = new KeyboardEvent('keydown', { code, cancelable: true });
          window.dispatchEvent(event);
          expect(event.defaultPrevented).toBe(true);
        }
      });
      expect(result.current.confirmation).toBeNull();
      for (const action of [mockStartStage, mockEndStage, mockAdvanceStage, mockStartNextSeries, mockSwitchMode])
        expect(action).not.toHaveBeenCalled();
      expect(useSessionStore.getState().preparationShotNumberResetIndices).toEqual([]);
      await act(async () => {
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'Numpad9' }));
        window.dispatchEvent(new KeyboardEvent('keydown', { code: 'F11' }));
      });
      expect(onPrint).toHaveBeenCalledOnce();
      expect(onToggleFullscreen).toHaveBeenCalledOnce();
    },
  );

  it.each(['handlePreparationClick', 'handleMatchClick'] as const)(
    'cancels a pending %s on join and does not revive it after leave',
    async (action) => {
      useDirectorMembershipStore.getState().completeHydration({ competitionId: null, revision: 0 });
      const { result } = renderHook(() => useModeSwitchActions());
      await act(async () => {
        await result.current[action]();
      });
      expect(result.current.confirmation).not.toBeNull();
      await act(async () => {
        useDirectorMembershipStore.getState().applyChange({ competitionId: 'remote-1', revision: 1 });
        await result.current.confirm();
        useDirectorMembershipStore.getState().applyChange({ competitionId: null, revision: 2 });
        await result.current.confirm();
      });
      expect(result.current.confirmation).toBeNull();
      for (const command of [mockStartStage, mockEndStage, mockAdvanceStage, mockStartNextSeries, mockSwitchMode])
        expect(command).not.toHaveBeenCalled();
    },
  );

  it('stops the remaining Match commands if join arrives during endStage', async () => {
    useSessionStore.getState().setCurrentSeriesStartIndex(1);
    useDirectorMembershipStore.getState().completeHydration({ competitionId: null, revision: 0 });
    mockEndStage.mockImplementationOnce(async () => {
      useDirectorMembershipStore.getState().applyChange({ competitionId: 'remote-1', revision: 1 });
    });
    const { result } = renderHook(() => useModeSwitchActions());
    await act(async () => {
      await result.current.handleMatchClick();
    });
    expect(mockEndStage).toHaveBeenCalledOnce();
    expect(mockAdvanceStage).not.toHaveBeenCalled();
    expect(mockStartNextSeries).not.toHaveBeenCalled();
  });
});

describe('confirmation context for athlete series changes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useCompetitionStore.getState().resetCompetition();
    useSessionStore.getState().resetSession();
    useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
    setCompetitionState({ competitionId: 'comp-1', phase: 'ACTIVE', scored: true });
    useSessionStore.getState().addShot(shot);
  });

  it.each(['series', 'athlete capability', 'unloaded'])(
    'cancels pending restart when %s changes while phase stays ACTIVE',
    async (change) => {
      const { result } = renderHook(() => useModeSwitchActions());
      await act(async () => {
        await result.current.handlePreparationClick();
      });
      expect(result.current.confirmation).not.toBeNull();
      await act(async () => {
        if (change === 'series') useCompetitionStore.setState({ seriesIndex: 2 });
        else if (change === 'unloaded')
          useCompetitionStore.setState({ targetControl: { status: 'unavailable', retryCompetitionId: null } });
        else
          useCompetitionStore.setState({
            targetControl: {
              status: 'loaded',
              value: {
                officialSighting: false,
                sightingAllowed: true,
                matchAllowed: true,
                matchUnavailableReason: null,
                selected: null,
                effective: 'MATCH',
              },
            },
          });
        await result.current.confirm();
      });
      expect(result.current.confirmation).toBeNull();
      expect(mockStartStage).not.toHaveBeenCalled();
    },
  );
});
