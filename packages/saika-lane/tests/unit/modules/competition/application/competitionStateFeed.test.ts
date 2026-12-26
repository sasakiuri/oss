// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

const logError = vi.fn();
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: logError }),
}));

import {
  createCompetitionStateReader,
  followCompetitionState,
} from '@/main/modules/competition/application/competitionStateFeed';
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { AnyDomainEvent } from '@/main/shared-infra/events/EventBus';
import type { CompetitionStateDto } from '@/shared/ipc/contracts';

import {
  createMockCompetitionRepository,
  createMockEventBus,
  createMockQueryBus,
  createMockTimerService,
} from '../../../../helpers/mockDependencies';

function dto(id: string, phase: CompetitionStateDto['phase'] = 'ACTIVE'): CompetitionStateDto {
  return {
    id,
    sessionId: `session-of-${id}`,
    phase,
    currentStageIndex: 0,
    currentSeriesIndex: 0,
    seriesShotCount: 0,
    timer: { remainingSeconds: 60, totalSeconds: 60, formattedRemaining: '01:00', isExpired: false },
    currentStageName: 'Match',
    scored: true,
    shotsPerSeries: 10,
    acc: 'DECIMAL',
    interruption: null,
    athleteTargetControl: null,
    effectiveMode: 'MATCH',
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe('followCompetitionState', () => {
  let eventBus: ReturnType<typeof createMockEventBus>;
  let competitions: ReturnType<typeof createMockCompetitionRepository>;
  let readState: ReturnType<typeof vi.fn<(competitionId: string) => Promise<CompetitionStateDto>>>;
  let published: CompetitionStateDto[];

  const change = (event: Record<string, unknown>) => eventBus.emit(event as unknown as AnyDomainEvent);

  beforeEach(() => {
    logError.mockClear();
    eventBus = createMockEventBus();
    competitions = createMockCompetitionRepository();
    readState = vi.fn(async (competitionId: string) => dto(competitionId));
    published = [];
    eventBus.on('CompetitionStateChanged', (event) => published.push(event.state));
  });

  it('announces the active competition after every kind of change it follows', async () => {
    vi.mocked(competitions.findActive).mockResolvedValue({ id: 'comp-1' } as CompetitionState);
    followCompetitionState({ eventBus, competitions, readState });
    const changes = [
      { type: 'CompetitionStarted', aggregateId: 'comp-1' },
      { type: 'PhaseChanged', aggregateId: 'comp-1' },
      { type: 'StageAdvanced', aggregateId: 'comp-1' },
      { type: 'SeriesCompleted', aggregateId: 'comp-1' },
      { type: 'CompetitionProgressChanged', aggregateId: 'comp-1' },
      { type: 'TimerExpired', aggregateId: 'comp-1' },
      { type: 'CompetitionFinished', aggregateId: 'comp-1' },
      { type: 'CompetitionInterruptionChanged', aggregateId: 'comp-1' },
      { type: 'AthleteTargetModeChanged', aggregateId: 'comp-1' },
      { type: 'PositionExtraNullified', aggregateId: 'session-1', competitionId: 'comp-1' },
      { type: 'ShotRecorded', aggregateId: 'session-1' },
    ];
    for (const event of changes) {
      change(event);
      await flush();
    }
    expect(published).toEqual(changes.map(() => dto('comp-1')));
  });

  it('covers the changes that arrive before a read starts with that read', async () => {
    vi.mocked(competitions.findActive).mockResolvedValue({ id: 'comp-1' } as CompetitionState);
    const first = deferred<CompetitionStateDto>();
    readState.mockReturnValueOnce(first.promise);
    followCompetitionState({ eventBus, competitions, readState });

    change({ type: 'ShotRecorded', aggregateId: 'session-1' });
    await flush();
    change({ type: 'CompetitionProgressChanged', aggregateId: 'comp-1' });
    change({ type: 'ShotRecorded', aggregateId: 'session-1' });
    first.resolve(dto('comp-1'));
    await flush();

    expect(readState).toHaveBeenCalledTimes(2);
    expect(published).toHaveLength(2);
  });

  it('keeps the competition that finished last while none is active, and ignores one that did not finish', async () => {
    readState.mockImplementation(async (id) => dto(id, id === 'finished' ? 'FINISHED' : 'SERIES_COMPLETE'));
    followCompetitionState({ eventBus, competitions, readState });

    change({ type: 'CompetitionFinished', aggregateId: 'finished' });
    await flush();
    change({ type: 'ShotRecorded', aggregateId: 'session-1' });
    await flush();
    change({ type: 'PhaseChanged', aggregateId: 'other' });
    await flush();

    expect(published.map((state) => [state.id, state.phase])).toEqual([
      ['finished', 'FINISHED'],
      ['finished', 'FINISHED'],
    ]);
  });

  it('announces nothing before any competition exists and logs a failed read', async () => {
    followCompetitionState({ eventBus, competitions, readState });
    change({ type: 'ShotRecorded', aggregateId: 'session-1' });
    await flush();
    expect(readState).not.toHaveBeenCalled();

    vi.mocked(competitions.findActive).mockResolvedValue({ id: 'comp-1' } as CompetitionState);
    readState.mockRejectedValueOnce(new Error('Session not found'));
    change({ type: 'PhaseChanged', aggregateId: 'comp-1' });
    await flush();
    change({ type: 'PhaseChanged', aggregateId: 'comp-1' });
    await flush();

    expect(logError).toHaveBeenCalledWith('Failed to read the competition state for the renderer', 'domain', {
      error: 'Session not found',
    });
    expect(published).toEqual([dto('comp-1')]);
  });

  it('distinguishes a failed lookup from a failed projection and resumes publishing on change', async () => {
    const failed = vi.fn();
    eventBus.on('CompetitionStateUnavailable', failed);
    vi.mocked(competitions.findActive)
      .mockRejectedValueOnce(new Error('lookup'))
      .mockResolvedValue({ id: 'comp-1', phase: 'ACTIVE', sessionId: 'session-1' } as CompetitionState);
    readState.mockRejectedValueOnce(new Error('projection'));
    followCompetitionState({ eventBus, competitions, readState });
    for (let i = 0; i < 3; i++) {
      change({ type: 'PhaseChanged', aggregateId: 'comp-1' });
      await flush();
    }
    expect(failed).toHaveBeenCalledTimes(2);
    expect(failed).toHaveBeenNthCalledWith(1, expect.objectContaining({ competitionId: null, activeSessionId: null }));
    expect(failed).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ competitionId: 'comp-1', activeSessionId: 'session-1' }),
    );
    expect(published).toEqual([dto('comp-1')]);
  });
  it('stops following when unsubscribed', async () => {
    vi.mocked(competitions.findActive).mockResolvedValue({ id: 'comp-1' } as CompetitionState);
    const stop = followCompetitionState({ eventBus, competitions, readState });
    stop();
    change({ type: 'PhaseChanged', aggregateId: 'comp-1' });
    await flush();
    expect(published).toEqual([]);
  });
});

describe('createCompetitionStateReader', () => {
  it('reads the state as getCompetitionState answers, with whether its clock runs now', async () => {
    const queryBus = createMockQueryBus();
    const timerService = createMockTimerService();
    vi.mocked(queryBus.execute).mockResolvedValue(dto('comp-1', 'SERIES_COMPLETE'));
    vi.mocked(timerService.sample).mockReturnValue({ running: true, remainingMs: 1000, sampledAt: 0, generation: 1 });

    const state = await createCompetitionStateReader(queryBus, timerService)('comp-1');

    expect(vi.mocked(queryBus.execute).mock.calls[0]![1]).toEqual({ competitionId: 'comp-1' });
    expect(state.timer).toEqual({ ...dto('comp-1').timer, running: true });
  });
});
