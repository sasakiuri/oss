// SPDX-License-Identifier: MIT
/**
 * What the Lane screen shows of the competition through a standalone run. Each step names the competition state main
 * holds afterwards and what main sends the renderer for it; the expected values are what the views read.
 */
import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { _resetAudioPlaybackForTest } from '@/renderer/presentation/hooks/useAudioPlayback';
import { useEventSubscriptions } from '@/renderer/presentation/hooks/useEventSubscriptions';
import { localProgressButtons } from '@/renderer/presentation/policies/localProgressControls';
import { useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import type { CompetitionStateDto, ShotDto } from '@/shared/ipc/contracts';

import { emit, installMockElectronAPI, type MockedElectronAPI } from '../../../../helpers/mockElectronAPI';
import { stubShotAudio } from '../../../../helpers/shotAudio';

vi.mock('@/assets/sounds/shot.wav', () => ({ default: 'mock-shot-sound.wav' }));

const STANDALONE = { membership: { competitionId: null, revision: 0 }, hydrated: true, hydrationFailed: false };
const INTERRUPTION_ID = '22222222-2222-4222-8222-222222222222';

/** Main's competition state: a Preparation stage (900 s) and a scored Match stage on a 4500 s stage clock. */
function state(overrides: Partial<CompetitionStateDto> = {}): CompetitionStateDto {
  return {
    id: 'comp-1',
    sessionId: 'session-1',
    phase: 'IDLE',
    currentStageIndex: 0,
    currentSeriesIndex: 0,
    seriesShotCount: 0,
    timer: { remainingSeconds: 900, totalSeconds: 900, formattedRemaining: '15:00', isExpired: false },
    currentStageName: 'Preparation',
    scored: false,
    shotsPerSeries: 10,
    acc: 'DECIMAL',
    interruption: null,
    athleteTargetControl: null,
    effectiveMode: 'SIGHTING',
    ...overrides,
  };
}

const MATCH = {
  currentStageIndex: 1,
  currentStageName: 'Match',
  scored: true,
  targetProfileId: 'ISSF_AIR_RIFLE_10M_2026',
  scoringGaugeProfileId: 'ISSF_AIR_4_50_2026',
  timer: { remainingSeconds: 4500, totalSeconds: 4500, formattedRemaining: '75:00', isExpired: false },
  effectiveMode: 'MATCH',
} satisfies Partial<CompetitionStateDto>;

let shotNumber = 0;
function shot(mode: 'SIGHTING' | 'MATCH'): ShotDto {
  shotNumber += 1;
  return {
    id: `shot-${shotNumber}`,
    shotNumber,
    x: 0,
    y: 0,
    score: 100,
    innerTen: false,
    timestamp: '2026-12-18T00:00:00Z',
    mode,
    isRecorded: true,
  };
}

/** What the views read: stage label inputs, the clock, the progress buttons, the face and the session notices. */
function visible() {
  const competition = useCompetitionStore.getState();
  const session = useSessionStore.getState();
  const buttons = localProgressButtons(STANDALONE, competition);
  const button = (b: (typeof buttons)['sighting']) =>
    `${b.label}${b.enabled ? '' : ' (disabled)'}${b.active ? ' *' : ''}`;
  return {
    competitionId: competition.competitionId,
    phase: competition.phase,
    scored: competition.scored,
    clock: competition.isTimerExpired ? 0 : competition.remainingSeconds,
    totalSeconds: competition.totalSeconds,
    waitingForDirector:
      competition.phase === 'SERIES_COMPLETE' &&
      competition.waitingForDirector &&
      !competition.isTimerExpired &&
      !competition.interruption,
    interruption: competition.interruption?.status ?? null,
    face: `${competition.targetProfileId ?? 'discipline'} / ${competition.scoringGaugeProfileId ?? 'discipline'}`,
    shotsPerSeries: competition.shotsPerSeries,
    acc: competition.acc,
    buttons: `${button(buttons.sighting)} | ${button(buttons.match)} | ${button(buttons.nextStage)}`,
    seriesStartIndex: session.currentSeriesStartIndex,
    notice: session.nullificationMessage,
  };
}

let api: MockedElectronAPI;
let main: CompetitionStateDto;

/** Main moves to `next`; `send` delivers what main sends the renderer for that change. */
async function step(next: CompetitionStateDto, send: () => void): Promise<void> {
  main = next;
  await act(async () => {
    send();
  });
}

const tick = (remainingSeconds: number, totalSeconds: number) =>
  emit('timerTick', { remainingSeconds, totalSeconds, formattedRemaining: '' });

beforeEach(() => {
  _resetAudioPlaybackForTest();
  stubShotAudio();
  shotNumber = 0;
  useCompetitionStore.getState().resetCompetition();
  useSessionStore.getState().resetSession();
  useDirectorMembershipStore.setState({ membership: { competitionId: null, revision: 0 }, hydrated: true });
  api = installMockElectronAPI();
  main = state();
  api.competition.getCompetitionState.mockImplementation(async () => ({ success: true, data: main }));
  api.session.getShotHistory.mockResolvedValue({ success: true, data: { shots: [], nullifiedExtras: [] } });
});

afterEach(() => {
  _resetAudioPlaybackForTest();
  vi.unstubAllGlobals();
});

describe('competition state on the Lane screen', () => {
  it('follows a standalone run from its start to its finish and the next competition', async () => {
    renderHook(() => useEventSubscriptions());
    const shown: ReturnType<typeof visible>[] = [];

    await step(state(), () => {
      emit('sessionStarted', { sessionId: 'session-1', discipline: 'AIR_RIFLE_10M' });
      emit('competitionStarted', {
        competitionId: 'comp-1',
        competitionTypeId: 'AR60',
        sessionId: 'session-1',
        config: {},
        shotsPerSeries: 10,
        acc: 'DECIMAL',
      });
    });
    shown.push(visible());

    await step(state({ phase: 'ACTIVE' }), () => {
      emit('phaseChanged', {
        previousPhase: 'IDLE',
        newPhase: 'ACTIVE',
        stageIndex: 0,
        seriesIndex: 0,
        stageName: 'Preparation',
        scored: false,
      });
      tick(900, 900);
    });
    shown.push(visible());

    for (const count of [1, 2]) {
      await step(state({ phase: 'ACTIVE', seriesShotCount: count }), () => {
        emit('shotRecorded', { sessionId: 'session-1', shot: shot('SIGHTING') });
        emit('competitionProgressChanged', {
          competitionId: 'comp-1',
          stageIndex: 0,
          seriesIndex: 0,
          shotCount: count,
        });
        tick(880, 900);
      });
    }
    shown.push(visible());

    const preparationEnded = { remainingSeconds: 0, totalSeconds: 900, formattedRemaining: '00:00', isExpired: true };
    await step(state({ phase: 'SERIES_COMPLETE', seriesShotCount: 2, timer: preparationEnded }), () => {
      emit('phaseChanged', {
        previousPhase: 'ACTIVE',
        newPhase: 'SERIES_COMPLETE',
        stageIndex: 0,
        seriesIndex: 0,
        stageName: 'Preparation',
        scored: false,
      });
    });
    shown.push(visible());

    const phaseOfMatch = (previousPhase: CompetitionStateDto['phase'], newPhase: CompetitionStateDto['phase']) => ({
      previousPhase,
      newPhase,
      stageIndex: 1,
      seriesIndex: 0,
      stageName: 'Match',
      scored: true,
      targetProfileId: MATCH.targetProfileId,
      scoringGaugeProfileId: MATCH.scoringGaugeProfileId,
    });
    await step(state({ ...MATCH, phase: 'STAGE_ENTERED' }), () => {
      emit('phaseChanged', phaseOfMatch('SERIES_COMPLETE', 'STAGE_ENTERED'));
    });
    shown.push(visible());

    await step(state({ ...MATCH, phase: 'ACTIVE' }), () => {
      emit('phaseChanged', phaseOfMatch('STAGE_ENTERED', 'ACTIVE'));
      tick(4500, 4500);
    });
    shown.push(visible());

    await step(state({ ...MATCH, phase: 'ACTIVE', seriesShotCount: 1 }), () => {
      emit('shotRecorded', { sessionId: 'session-1', shot: shot('MATCH') });
      emit('competitionProgressChanged', { competitionId: 'comp-1', stageIndex: 1, seriesIndex: 0, shotCount: 1 });
      tick(4400, 4500);
    });
    shown.push(visible());

    await step(main, () => {
      emit('positionExtraNullified', { sessionId: 'session-1', competitionId: 'comp-1' });
    });
    shown.push(visible());

    await step(state({ ...MATCH, phase: 'ACTIVE', seriesShotCount: 2 }), () => {
      emit('shotRecorded', { sessionId: 'session-1', shot: shot('MATCH') });
      emit('competitionProgressChanged', { competitionId: 'comp-1', stageIndex: 1, seriesIndex: 0, shotCount: 2 });
    });
    shown.push(visible());

    // The tenth shot moves the stage on to its next series (automatic transition).
    await step(state({ ...MATCH, phase: 'ACTIVE', currentSeriesIndex: 1 }), () => {
      emit('shotRecorded', { sessionId: 'session-1', shot: shot('MATCH') });
      emit('competitionProgressChanged', { competitionId: 'comp-1', stageIndex: 1, seriesIndex: 1, shotCount: 0 });
    });
    shown.push(visible());

    const interruption = (status: 'PAUSED' | 'SIGHTING' | 'RUNNING_MATCH') => ({
      interruptionId: INTERRUPTION_ID,
      status,
      remainingSeconds: 3000,
      unlimitedSightingShots: false,
    });
    for (const status of ['PAUSED', 'SIGHTING', 'RUNNING_MATCH'] as const) {
      await step(
        state({
          ...MATCH,
          phase: 'ACTIVE',
          currentSeriesIndex: 1,
          interruption: { ...interruption(status), restartHold: false },
        }),
        () => {
          emit('competitionInterruptionChanged', { competitionId: 'comp-1', ...interruption(status) });
          if (status === 'PAUSED') tick(3000, 4500);
        },
      );
      shown.push(visible());
    }

    // The last shot completes the stage's last series; main drops the running interruption and the stage clock runs on.
    await step(state({ ...MATCH, phase: 'SERIES_COMPLETE', currentSeriesIndex: 1, seriesShotCount: 10 }), () => {
      emit('shotRecorded', { sessionId: 'session-1', shot: shot('MATCH') });
      emit('seriesCompleted', { stageIndex: 1, seriesIndex: 1, shotCount: 10 });
      tick(2900, 4500);
    });
    shown.push(visible());

    // The stage clock runs out.
    const expired = { remainingSeconds: 0, totalSeconds: 4500, formattedRemaining: '00:00', isExpired: true };
    await step(
      state({ ...MATCH, phase: 'SERIES_COMPLETE', currentSeriesIndex: 1, seriesShotCount: 10, timer: expired }),
      () => {
        tick(0, 4500);
        emit('timerExpired', { stageIndex: 1 });
        emit('phaseChanged', { ...phaseOfMatch('SERIES_COMPLETE', 'SERIES_COMPLETE'), seriesIndex: 1 });
      },
    );
    shown.push(visible());

    await step(
      state({ ...MATCH, phase: 'FINISHED', currentSeriesIndex: 1, seriesShotCount: 10, timer: expired }),
      () => {
        emit('competitionFinished', { sessionId: 'session-1' });
        emit('phaseChanged', { ...phaseOfMatch('SERIES_COMPLETE', 'FINISHED'), seriesIndex: 1 });
      },
    );
    shown.push(visible());

    await step(state({ id: 'comp-2', sessionId: 'session-2', acc: 'RING', shotsPerSeries: 5 }), () => {
      emit('sessionStarted', { sessionId: 'session-2', discipline: 'AIR_RIFLE_10M' });
      emit('competitionStarted', {
        competitionId: 'comp-2',
        competitionTypeId: 'AR60',
        sessionId: 'session-2',
        config: {},
        shotsPerSeries: 5,
        acc: 'RING',
      });
    });
    shown.push(visible());

    const preparation = { scored: false, face: 'discipline / discipline', shotsPerSeries: 10, acc: 'DECIMAL' };
    const match = {
      scored: true,
      face: 'ISSF_AIR_RIFLE_10M_2026 / ISSF_AIR_4_50_2026',
      shotsPerSeries: 10,
      acc: 'DECIMAL',
    };
    const common = { competitionId: 'comp-1', waitingForDirector: false, interruption: null, notice: null };
    expect(shown).toEqual([
      {
        ...common,
        ...preparation,
        phase: 'IDLE',
        clock: 0,
        totalSeconds: 0,
        buttons: 'Preparation | Match (disabled) | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...preparation,
        phase: 'ACTIVE',
        clock: 900,
        totalSeconds: 900,
        buttons: 'Preparation * | Match | End Preparation',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...preparation,
        phase: 'ACTIVE',
        clock: 880,
        totalSeconds: 900,
        buttons: 'Preparation * | Match | End Preparation',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...preparation,
        phase: 'SERIES_COMPLETE',
        clock: 880,
        totalSeconds: 900,
        buttons: 'Preparation | Match | Advance',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'STAGE_ENTERED',
        clock: 880,
        totalSeconds: 900,
        buttons: 'Preparation | Match | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'ACTIVE',
        clock: 4500,
        totalSeconds: 4500,
        buttons: 'Preparation | Match (disabled) * | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'ACTIVE',
        clock: 4400,
        totalSeconds: 4500,
        buttons: 'Preparation | Match (disabled) * | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'ACTIVE',
        clock: 4400,
        totalSeconds: 4500,
        buttons: 'Preparation | Match (disabled) * | Next Stage (disabled)',
        seriesStartIndex: 0,
        notice: 'Extra shot nullified. Target reset to Sighting.',
      },
      {
        ...common,
        ...match,
        phase: 'ACTIVE',
        clock: 4400,
        totalSeconds: 4500,
        buttons: 'Preparation | Match (disabled) * | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'ACTIVE',
        clock: 4400,
        totalSeconds: 4500,
        buttons: 'Preparation | Match (disabled) * | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'ACTIVE',
        clock: 3000,
        totalSeconds: 4500,
        interruption: 'PAUSED',
        buttons: 'Preparation | Match (disabled) * | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'ACTIVE',
        clock: 3000,
        totalSeconds: 4500,
        interruption: 'SIGHTING',
        buttons: 'Preparation | Match (disabled) * | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'ACTIVE',
        clock: 3000,
        totalSeconds: 4500,
        interruption: 'RUNNING_MATCH',
        buttons: 'Preparation | Match (disabled) * | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'SERIES_COMPLETE',
        clock: 2900,
        totalSeconds: 4500,
        buttons: 'Preparation | Match | Advance',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'SERIES_COMPLETE',
        clock: 0,
        totalSeconds: 4500,
        buttons: 'Preparation | Match | Advance',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...match,
        phase: 'FINISHED',
        clock: 0,
        totalSeconds: 4500,
        buttons: 'Preparation (disabled) | Match (disabled) | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
      {
        ...common,
        ...preparation,
        competitionId: 'comp-2',
        phase: 'IDLE',
        clock: 0,
        totalSeconds: 0,
        shotsPerSeries: 5,
        acc: 'RING',
        buttons: 'Preparation | Match (disabled) | Next Stage (disabled)',
        seriesStartIndex: 0,
      },
    ]);
  });

  it('draws the face main scores shots with before Preparation', async () => {
    renderHook(() => useEventSubscriptions());
    const round = {
      targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
      scoringGaugeProfileId: 'ISSF_SMALLBORE_5_60_2026',
    };
    await step(state(round), () => {
      emit('competitionStarted', {
        competitionId: 'comp-1',
        competitionTypeId: 'RFPM',
        sessionId: 'session-1',
        config: {},
        shotsPerSeries: 5,
        acc: 'RING',
        ...round,
      });
    });
    expect(visible()).toMatchObject({
      phase: 'IDLE',
      face: 'ISSF_PISTOL_25M_RAPID_FIRE_2026 / ISSF_SMALLBORE_5_60_2026',
    });
  });

  it('shows the athlete target controls main reports for the running series', async () => {
    renderHook(() => useEventSubscriptions());
    const control = (matchAllowed: boolean) => ({
      officialSighting: false,
      sightingAllowed: true,
      matchAllowed,
      matchUnavailableReason: matchAllowed ? null : ('SIGHTING_REQUIRED' as const),
      selected: null,
      effective: 'SIGHTING' as const,
    });
    const running = state({ ...MATCH, phase: 'ACTIVE', currentSeriesIndex: 2, athleteTargetControl: control(false) });
    await step(running, () => {
      emit('competitionStarted', {
        competitionId: 'comp-1',
        competitionTypeId: 'R3P60',
        sessionId: 'session-1',
        config: {},
        shotsPerSeries: 10,
        acc: 'DECIMAL',
      });
      emit('phaseChanged', {
        previousPhase: 'IDLE',
        newPhase: 'ACTIVE',
        stageIndex: 1,
        seriesIndex: 2,
        stageName: 'Match',
        scored: true,
        targetProfileId: MATCH.targetProfileId,
        scoringGaugeProfileId: MATCH.scoringGaugeProfileId,
      });
    });
    const before = visible().buttons;
    // A sighting shot in a scored stage is not counted; main reports the series' controls after it.
    await step({ ...running, athleteTargetControl: control(true) }, () => {
      emit('shotRecorded', { sessionId: 'session-1', shot: shot('SIGHTING') });
    });
    expect([before, visible().buttons]).toEqual([
      'Sighting * | Match (disabled) | Next Stage (disabled)',
      'Sighting * | Match | Next Stage (disabled)',
    ]);
  });

  it('shows zero after a commanded expiry that sends no final tick', async () => {
    renderHook(() => useEventSubscriptions());
    await step(state({ ...MATCH, phase: 'ACTIVE' }), () => {
      emit('competitionStarted', {
        competitionId: 'comp-1',
        competitionTypeId: 'AR60',
        sessionId: 'session-1',
        config: {},
        shotsPerSeries: 10,
        acc: 'DECIMAL',
      });
      emit('phaseChanged', {
        previousPhase: 'IDLE',
        newPhase: 'ACTIVE',
        stageIndex: 1,
        seriesIndex: 0,
        stageName: 'Match',
        scored: true,
      });
      tick(37, 4500);
    });
    const expired = { remainingSeconds: 0, totalSeconds: 4500, formattedRemaining: '00:00', isExpired: true };
    await step(state({ ...MATCH, phase: 'SERIES_COMPLETE', timer: expired }), () => {
      emit('timerExpired', { stageIndex: 1 });
      emit('phaseChanged', {
        previousPhase: 'ACTIVE',
        newPhase: 'SERIES_COMPLETE',
        stageIndex: 1,
        seriesIndex: 0,
        stageName: 'Match',
        scored: true,
      });
    });
    expect(visible()).toMatchObject({ phase: 'SERIES_COMPLETE', clock: 0, totalSeconds: 4500 });
  });
});
