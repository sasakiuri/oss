// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { BR60S } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import { LaneTimerService } from '@/main/modules/competition/infra/LaneTimerService';
import { CompetitionInterruptionService } from '@/main/modules/competition-interruption/application/CompetitionInterruptionService';
import type { ICompetitionInterruptionRepository } from '@/main/modules/competition-interruption/domain/ICompetitionInterruptionRepository';
import { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import { LocalCompetitionInterruptionRepository } from '@/main/modules/competition-interruption/infra/LocalCompetitionInterruptionRepository';
import { SessionContextCache } from '@/main/modules/connection/infra/SessionContextCache';
import type { SwitchModeInput } from '@/main/modules/session';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import { TypedEventBus, type IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import { athleteCompetition, selectAthlete } from '../../../../helpers/athleteCompetition';
import { buildSession } from '../../../../helpers/factories';
import {
  createMockCompetitionRepository,
  createMockCommandBus,
  createMockEventBus,
  createMockSessionRepository,
  createMockStorage,
} from '../../../../helpers/mockDependencies';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({ warn: vi.fn(), error: vi.fn(), debug: vi.fn(), info: vi.fn() }),
}));

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const INTERRUPTION_ID = '22222222-2222-4222-8222-222222222222';

describe('CompetitionInterruptionService', () => {
  let stored: LaneInterruptionRecord | null;
  let repository: ICompetitionInterruptionRepository;
  let competitionRepository: ICompetitionRepository;
  let timerService: ICompetitionTimer;
  let commandBus: CommandBus;
  let eventBus: IEventBus;
  let service: CompetitionInterruptionService;
  let sessions: ReturnType<typeof createMockSessionRepository>;

  beforeEach(() => {
    const activeCompetition = CompetitionState.create(COMPETITION_ID, 'session-1', BR60S.config).startStage();
    stored = null;
    repository = {
      findByCompetitionId: vi.fn(() => stored),
      save: vi.fn((record) => {
        stored = record;
      }),
      delete: vi.fn(() => {
        stored = null;
      }),
    };
    competitionRepository = createMockCompetitionRepository('unconfigured');
    vi.mocked(competitionRepository.findById).mockResolvedValue(activeCompetition);
    vi.mocked(competitionRepository.findActive).mockResolvedValue(activeCompetition);
    timerService = {
      stop: vi.fn(),
      pause: vi.fn().mockResolvedValue({ remainingSeconds: 240, totalSeconds: 600 }),
      resumeAt: vi.fn().mockResolvedValue(undefined),
    } as unknown as ICompetitionTimer;
    commandBus = createMockCommandBus();
    vi.mocked(commandBus.execute).mockResolvedValue(undefined);
    eventBus = createMockEventBus();
    sessions = createMockSessionRepository();
    vi.mocked(sessions.findById).mockImplementation(async () => buildSession());
    service = new CompetitionInterruptionService(
      repository,
      competitionRepository,
      timerService,
      commandBus,
      eventBus,
      sessions,
    );
  });

  it('saves restart capture evidence before deleting the saved clock', async () => {
    const active = (await competitionRepository.findActive())!;
    await service.holdAfterRestart(active, 200, false);
    expect(stored).toMatchObject({ remainingTimeVerified: false });
    expect(vi.mocked(repository.save).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(timerService.stop).mock.invocationCallOrder[0]!,
    );
  });

  it('keeps the saved deadline if the hold record cannot be written', async () => {
    vi.mocked(repository.save).mockImplementation(() => {
      throw new Error('Disk failure');
    });
    await expect(service.holdAfterRestart((await competitionRepository.findActive())!, 200, true)).rejects.toThrow(
      'Disk failure',
    );
    expect(timerService.stop).not.toHaveBeenCalled();
  });

  it('persists the exact Lane countdown when a pause is applied', async () => {
    const record = await service.pause({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      pausedAt: new Date('2026-08-31T01:00:00.000Z'),
    });

    expect(timerService.pause).toHaveBeenCalledWith(COMPETITION_ID);
    expect(record).toMatchObject({
      status: 'PAUSED',
      capturedRemainingSeconds: 240,
      capturedTotalSeconds: 600,
    });
    expect(eventBus.emit).toHaveBeenCalledWith(expect.objectContaining({ type: 'CompetitionInterruptionChanged' }));
  });

  it('keeps the captured time evidence through resume without carrying the restart flags or stale grant', async () => {
    const identity = { competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID };
    const capture = {
      ...identity,
      pausedAt: new Date(100),
      capturedAt: new Date(900),
      capturedRemainingSeconds: 210,
      capturedTotalSeconds: 604,
      remainingTimeVerified: false,
    };
    stored = LaneInterruptionRecord.reconstruct({
      ...capture,
      status: 'RESUME_PENDING',
      clockContinuityLost: true,
      updatedAt: new Date(1000),
      resumeAt: new Date(1200),
      authorizedRemainingSeconds: 310,
      unlimitedSightingShots: false,
    });
    const timerStartAt = new Date('2026-08-31T01:10:00Z');
    const grant = { authorizedRemainingSeconds: 320, unlimitedSightingShots: true };
    const expected = { ...capture, ...grant, resumeAt: timerStartAt, restartHold: false, clockContinuityLost: false };
    const resumed = await service.resume({ ...identity, ...grant, timerStartAt });
    const pending = vi.mocked(repository.save).mock.calls[0]![0];
    expect(pending).toMatchObject({ ...expected, status: 'RESUME_PENDING' });
    expect(pending.updatedAt.getTime()).toBeGreaterThan(1000);
    expect(resumed).toMatchObject({ ...expected, status: 'SIGHTING' });
    const matched = await service.resumeMatch(identity);
    expect(matched).toMatchObject({ ...expected, status: 'RUNNING_MATCH' });
    expect(Object.isFrozen(matched)).toBe(true);
  });

  it('uses a recoverable pending state while applying an authorized sighting resume', async () => {
    await service.pause({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      pausedAt: new Date('2026-08-31T01:00:00.000Z'),
    });
    vi.mocked(timerService.resumeAt).mockRejectedValueOnce(new Error('timer unavailable'));
    const input = {
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      timerStartAt: new Date('2026-08-31T01:10:00.000Z'),
      authorizedRemainingSeconds: 540,
      unlimitedSightingShots: true,
    };

    await expect(service.resume(input)).rejects.toThrow('timer unavailable');
    expect(stored?.status).toBe('RESUME_PENDING');

    const resumed = await service.resume(input);
    expect(resumed.status).toBe('SIGHTING');
    expect(timerService.resumeAt).toHaveBeenLastCalledWith(
      COMPETITION_ID,
      '2026-08-31T01:10:00.000Z',
      540,
      expect.any(Function),
    );
    expect(commandBus.execute).toHaveBeenCalledTimes(2);

    const matched = await service.resumeMatch({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID });
    expect(matched.status).toBe('RUNNING_MATCH');

    const duplicatePause = await service.pause({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      pausedAt: new Date('2026-08-31T01:11:00.000Z'),
    });
    expect(duplicatePause.status).toBe('RUNNING_MATCH');
    expect(timerService.pause).toHaveBeenCalledTimes(1);
  });

  it.each(['resume', 'resumeMatch'] as const)(
    'restores SIGHTING in an unscored stage through %s',
    async (operation) => {
      await service.pause({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID, pausedAt: new Date() });
      await service.resume({
        competitionId: COMPETITION_ID,
        interruptionId: INTERRUPTION_ID,
        timerStartAt: new Date(),
        authorizedRemainingSeconds: 240,
        unlimitedSightingShots: operation === 'resumeMatch',
      });
      if (operation === 'resumeMatch')
        await service.resumeMatch({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID });
      const expectedCalls = operation === 'resume' ? 1 : 2;
      expect(commandBus.execute).toHaveBeenCalledTimes(expectedCalls);
      expect(
        vi.mocked(commandBus.execute).mock.calls.map(([, input]) => (input as SwitchModeInput).mode.value),
      ).toEqual(Array(expectedCalls).fill('SIGHTING'));
      expect(commandBus.execute).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ preserveSeries: true, mode: expect.objectContaining({ value: 'SIGHTING' }) }),
      );
    },
  );

  it.each(['read', 'switch', 'completed'] as const)(
    'keeps match resumption retryable after failure unless the interruption ended (%s)',
    async (failure) => {
      const identity = { competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID };
      const competition = CompetitionState.create(COMPETITION_ID, 'session-1', BR60S.config)
        .startStage()
        .endStage()
        .advanceToNextStage()
        .startNextSeries();
      vi.mocked(competitionRepository.findById).mockResolvedValue(competition);
      await service.pause({ ...identity, pausedAt: new Date() });
      const sighting = await service.resume({
        ...identity,
        timerStartAt: new Date(),
        authorizedRemainingSeconds: 240,
        unlimitedSightingShots: true,
      });
      vi.mocked(eventBus.emit).mockClear();
      vi.mocked(commandBus.execute).mockClear();
      const fault = new Error('mode unavailable');
      if (failure === 'read') vi.mocked(sessions.findById).mockRejectedValueOnce(fault);
      else
        vi.mocked(commandBus.execute).mockImplementationOnce(async () => {
          if (failure === 'completed') service.clear(COMPETITION_ID);
          throw fault;
        });
      await expect(service.resumeMatch(identity)).rejects.toBe(fault);
      expect(eventBus.emit).not.toHaveBeenCalled();
      expect(service.get(COMPETITION_ID)).toEqual(failure === 'completed' ? null : sighting);
      if (failure === 'completed') return;
      vi.mocked(commandBus.execute).mockClear();
      const applied = await service.resumeMatch(identity);
      expect(applied.status).toBe('RUNNING_MATCH');
      expect(await service.resumeMatch(identity)).toEqual(applied);
      expect(eventBus.emit).toHaveBeenCalledOnce();
      expect(commandBus.execute).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        expect.objectContaining({ mode: expect.objectContaining({ value: 'MATCH' }), preserveSeries: true }),
      );
    },
  );

  it('recognizes an unchanged grant across storage reads that reconstruct the interruption', async () => {
    const durable = new CompetitionInterruptionService(
      new LocalCompetitionInterruptionRepository(createMockStorage()),
      competitionRepository,
      timerService,
      commandBus,
      eventBus,
      sessions,
    );
    const identity = { competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID };
    await durable.pause({ ...identity, pausedAt: new Date() });
    const sighting = await durable.resume({
      ...identity,
      timerStartAt: new Date(),
      authorizedRemainingSeconds: 240,
      unlimitedSightingShots: true,
    });
    expect(durable.get(COMPETITION_ID)).toEqual(sighting);
    expect((await durable.resumeMatch(identity)).status).toBe('RUNNING_MATCH');
    expect(timerService.resumeAt).toHaveBeenCalledOnce();
  });

  describe('interruptions superseded during asynchronous resumption', () => {
    const identity = { competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID };
    const grant = {
      ...identity,
      timerStartAt: new Date('2026-08-31T01:10:00.000Z'),
      authorizedRemainingSeconds: 240,
      unlimitedSightingShots: true,
    };

    beforeEach(async () => {
      await service.pause({ ...identity, pausedAt: new Date() });
      vi.mocked(eventBus.emit).mockClear();
    });

    it('applies identical overlapping timer grants only once', async () => {
      const [first, second] = await Promise.all([service.resume(grant), service.resume(structuredClone(grant))]);
      expect(first.status).toBe('SIGHTING');
      expect(second).toEqual(first);
      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(timerService.resumeAt).toHaveBeenCalledOnce();
      expect(eventBus.emit).toHaveBeenCalledOnce();
    });

    it('keeps a failed shared timer grant retryable', async () => {
      const failure = new Error('timer failed');
      vi.mocked(timerService.resumeAt).mockRejectedValueOnce(failure);
      const results = await Promise.allSettled([service.resume(grant), service.resume(grant)]);
      expect(results).toEqual([
        { status: 'rejected', reason: failure },
        { status: 'rejected', reason: failure },
      ]);
      expect(service.get(COMPETITION_ID)?.status).toBe('RESUME_PENDING');
      expect((await service.resume(grant)).status).toBe('SIGHTING');
      expect(timerService.resumeAt).toHaveBeenCalledTimes(2);
    });

    it('allows a different grant to supersede an in-flight timer resume', async () => {
      const first = service.resume(grant);
      const next = service.resume({ ...grant, authorizedRemainingSeconds: 120 });
      await expect(first).rejects.toMatchObject({ code: 'LANE_TIMER_RUN_BLOCKED' });
      await expect(next).resolves.toMatchObject({ status: 'SIGHTING', authorizedRemainingSeconds: 120 });
      expect(timerService.resumeAt).toHaveBeenCalledExactlyOnceWith(
        COMPETITION_ID,
        grant.timerStartAt.toISOString(),
        120,
        expect.any(Function),
      );
    });

    it('runs the saved grant even if the caller changes its request while the competition loads', async () => {
      const request = structuredClone(grant);
      const result = service.resume(request);
      request.timerStartAt.setUTCSeconds(59);
      request.authorizedRemainingSeconds = 120;
      await result;
      expect(timerService.resumeAt).toHaveBeenCalledExactlyOnceWith(
        COMPETITION_ID,
        grant.timerStartAt.toISOString(),
        240,
        expect.any(Function),
      );
    });

    it('shares a single mode switch and notification between concurrent match resumptions', async () => {
      await service.resume(grant);
      vi.mocked(eventBus.emit).mockClear();
      vi.mocked(commandBus.execute).mockClear();
      const [first, retry] = await Promise.all([service.resumeMatch(identity), service.resumeMatch(identity)]);
      expect(first.status).toBe('RUNNING_MATCH');
      expect(retry).toEqual(first);
      expect(commandBus.execute).toHaveBeenCalledOnce();
      expect(eventBus.emit).toHaveBeenCalledOnce();
    });

    it('does not acknowledge provisional MATCH to a retry if switching fails', async () => {
      const sighting = await service.resume(grant);
      const failure = new Error('mode unavailable');
      const retries: Promise<LaneInterruptionRecord>[] = [];
      vi.mocked(commandBus.execute).mockImplementationOnce(async () => {
        expect(service.get(COMPETITION_ID)?.status).toBe('RUNNING_MATCH');
        retries.push(service.resumeMatch(identity), service.resume(grant));
        throw failure;
      });
      await expect(service.resumeMatch(identity)).rejects.toBe(failure);
      expect(await Promise.allSettled(retries)).toEqual([
        { status: 'rejected', reason: failure },
        { status: 'rejected', reason: failure },
      ]);
      expect(service.get(COMPETITION_ID)).toEqual(sighting);
      expect((await service.resumeMatch(identity)).status).toBe('RUNNING_MATCH');
    });

    it('checks each caller individually before confirming a shared match resumption', async () => {
      await service.resume(grant);
      const first = service.resumeMatch(identity);
      const retry = service.resumeMatch(identity, () => {
        throw new Error('no longer joined');
      });
      await expect(first).resolves.toMatchObject({ status: 'RUNNING_MATCH' });
      await expect(retry).rejects.toThrow('no longer joined');
    });

    it('does not switch modes after clearing the pending resume during the session read', async () => {
      vi.mocked(sessions.findById).mockImplementationOnce(async () => {
        service.clear(COMPETITION_ID);
        return buildSession();
      });
      await expect(service.resume(grant)).rejects.toThrow('interruption changed');
      expect(commandBus.execute).not.toHaveBeenCalled();
      expect(timerService.resumeAt).not.toHaveBeenCalled();
      expect(service.get(COMPETITION_ID)).toBeNull();
    });

    it('does not start the timer after a new hold overrides the grant during the mode switch', async () => {
      vi.mocked(commandBus.execute).mockImplementationOnce(async () => {
        service.restoreTimedPause(COMPETITION_ID);
      });
      await expect(service.resume(grant)).rejects.toThrow('interruption changed');
      expect(timerService.resumeAt).not.toHaveBeenCalled();
      expect(service.get(COMPETITION_ID)?.status).toBe('PAUSED');
    });

    it('distinguishes a replacement grant with the same ID, phase and update time', async () => {
      vi.mocked(sessions.findById).mockImplementationOnce(async () => {
        repository.save(LaneInterruptionRecord.reconstruct({ ...stored!, authorizedRemainingSeconds: 120 }));
        return buildSession();
      });
      await expect(service.resume(grant)).rejects.toThrow('interruption changed');
      expect(timerService.resumeAt).not.toHaveBeenCalled();
      expect(service.get(COMPETITION_ID)?.authorizedRemainingSeconds).toBe(120);
    });

    it('rechecks a pending grant at the actual timer start', async () => {
      vi.mocked(timerService.resumeAt).mockImplementationOnce(async (_, __, ___, check) => {
        service.restoreTimedPause(COMPETITION_ID);
        check?.();
      });
      await expect(service.resume(grant)).rejects.toMatchObject({ code: 'LANE_TIMER_RUN_BLOCKED' });
      expect(service.get(COMPETITION_ID)?.status).toBe('PAUSED');
    });

    it.each([true, false])(
      'does not overwrite or delete a newer pause after the timer returns (active: %s)',
      async (active) => {
        const competition = (await competitionRepository.findActive())!;
        const replacement = LaneInterruptionRecord.reconstruct({ ...stored!, interruptionId: 'replacement' });
        vi.mocked(timerService.resumeAt).mockImplementationOnce(async () => {
          repository.save(replacement);
          vi.mocked(competitionRepository.findById).mockResolvedValueOnce(active ? competition : null);
        });
        await expect(service.resume(grant)).rejects.toThrow();
        expect(service.get(COMPETITION_ID)).toEqual(replacement);
        expect(eventBus.emit).not.toHaveBeenCalled();
      },
    );

    it.each(['competition', 'mode', 'switch'] as const)(
      'does not restore MATCH after the interruption ends during %s',
      async (step) => {
        await service.resume(grant);
        vi.mocked(commandBus.execute).mockClear();
        vi.mocked(eventBus.emit).mockClear();
        if (step === 'competition') {
          vi.mocked(competitionRepository.findById).mockImplementationOnce(async () => {
            service.clear(COMPETITION_ID);
            return competitionRepository.findActive();
          });
        } else if (step === 'mode') {
          vi.mocked(sessions.findById).mockImplementationOnce(async () => {
            service.clear(COMPETITION_ID);
            return buildSession();
          });
        } else {
          vi.mocked(commandBus.execute).mockImplementationOnce(async () => service.clear(COMPETITION_ID));
        }

        await expect(service.resumeMatch(identity)).rejects.toThrow('interruption changed');
        expect(service.get(COMPETITION_ID)).toBeNull();
        expect(eventBus.emit).not.toHaveBeenCalled();
        expect(commandBus.execute).toHaveBeenCalledTimes(step === 'switch' ? 1 : 0);
      },
    );
  });

  it('keeps resume pending and retryable if the timer deadline cannot be saved', async () => {
    const storage = createMockStorage();
    const timer = new LaneTimerService(competitionRepository, eventBus, storage);
    const control = new CompetitionInterruptionService(
      repository,
      competitionRepository,
      timer,
      commandBus,
      eventBus,
      sessions,
    );
    const identity = { competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID };
    await control.pause({ ...identity, pausedAt: new Date() });
    vi.mocked(eventBus.emit).mockClear();
    const grant = {
      ...identity,
      timerStartAt: new Date(),
      authorizedRemainingSeconds: 240,
      unlimitedSightingShots: false,
    };
    vi.mocked(storage.set).mockImplementationOnce(() => {
      throw new Error('Clock storage unavailable');
    });
    try {
      await expect(control.resume(grant)).rejects.toThrow('Clock storage unavailable');
      expect(control.get(COMPETITION_ID)?.status).toBe('RESUME_PENDING');
      expect(timer.sample(COMPETITION_ID)).toBeNull();
      expect(eventBus.emit).not.toHaveBeenCalled();
      await expect(control.resume(grant)).resolves.toMatchObject({ status: 'RUNNING_MATCH' });
      expect(timer.sample(COMPETITION_ID)?.running).toBe(true);
    } finally {
      timer.dispose();
    }
  });

  it('publishes the expired phase without an obsolete pending resume', async () => {
    const bus = new TypedEventBus();
    const timer = new LaneTimerService(competitionRepository, bus, createMockStorage());
    const control = new CompetitionInterruptionService(
      repository,
      competitionRepository,
      timer,
      commandBus,
      bus,
      sessions,
    );
    let current = CompetitionState.create(COMPETITION_ID, 'session-1', BR60S.config).startStage();
    vi.mocked(competitionRepository.findById).mockImplementation(async () => current);
    vi.mocked(competitionRepository.save).mockImplementation(async (state) => {
      current = state;
    });
    const published: (LaneInterruptionRecord | null)[] = [];
    bus.on('PhaseChanged', () => {
      published.push(control.get(COMPETITION_ID));
    });
    await control.pause({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      pausedAt: new Date(Date.now() - 10000),
    });
    await expect(
      control.resume({
        competitionId: COMPETITION_ID,
        interruptionId: INTERRUPTION_ID,
        timerStartAt: new Date(Date.now() - 5000),
        authorizedRemainingSeconds: 1,
        unlimitedSightingShots: false,
      }),
    ).rejects.toThrow('The authorized Lane timer expired before the resume operation completed');
    expect(published).toEqual([null]);
  });

  it('clears the interruption when the authorized stage timer expires during resume', async () => {
    const match = CompetitionState.create(COMPETITION_ID, 'session-1', BR60S.config)
      .startStage()
      .endStage()
      .advanceToNextStage()
      .startNextSeries();
    vi.mocked(competitionRepository.findById).mockResolvedValue(match);
    await service.pause({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID, pausedAt: new Date() });
    vi.mocked(timerService.resumeAt).mockImplementationOnce(async () => {
      vi.mocked(competitionRepository.findById).mockResolvedValue(match.expireTimer());
    });

    await expect(
      service.resume({
        competitionId: COMPETITION_ID,
        interruptionId: INTERRUPTION_ID,
        timerStartAt: new Date(),
        authorizedRemainingSeconds: 240,
        unlimitedSightingShots: false,
      }),
    ).rejects.toThrow('The authorized Lane timer expired before the resume operation completed');
    expect(service.get(COMPETITION_ID)).toBeNull();
  });

  it('persists RUNNING_MATCH before switching mode so a concurrent refresh reads the resumed mode', async () => {
    const competition = CompetitionState.create(COMPETITION_ID, 'session-1', BR60S.config)
      .startStage()
      .endStage()
      .advanceToNextStage()
      .startNextSeries();
    vi.mocked(competitionRepository.findById).mockResolvedValue(competition);
    vi.mocked(competitionRepository.findActive).mockResolvedValue(competition);
    await service.pause({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID, pausedAt: new Date() });
    await service.resume({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      timerStartAt: new Date(),
      authorizedRemainingSeconds: 240,
      unlimitedSightingShots: true,
    });
    const cache = new SessionContextCache(eventBus);
    await cache.bootstrap(sessions, competitionRepository, service);
    expect(cache.getContext().mode.value).toBe('SIGHTING');
    vi.mocked(commandBus.execute).mockImplementationOnce(async (_token, input) => {
      expect(repository.findByCompetitionId(COMPETITION_ID)?.status).toBe('RUNNING_MATCH');
      await cache.bootstrap(sessions, competitionRepository, service);
      expect(cache.getContext().mode.value).toBe('MATCH');
      expect((input as SwitchModeInput).mode.value).toBe('MATCH');
    });

    await service.resumeMatch({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID });

    expect(stored?.status).toBe('RUNNING_MATCH');
    expect(cache.getContext().mode.value).toBe('MATCH');
  });

  it.each(['resume', 'resumeMatch'] as const)(
    'reapplies the aggregate selection and cutoff through %s',
    async (operation) => {
      for (const [selection, count, expected] of [
        [undefined, 0, 'MATCH'],
        ['SIGHTING', 0, 'SIGHTING'],
        ['MATCH', 0, 'MATCH'],
        [undefined, 1, 'MATCH'],
        ['MATCH', 1, 'MATCH'],
      ] as const) {
        let state = CompetitionState.reconstruct({ ...athleteCompetition(), id: COMPETITION_ID });
        if (count) state = state.recordShotInSeries();
        if (selection) {
          if (selection === 'MATCH' && count === 0) state = selectAthlete(state, 'SIGHTING');
          state = selectAthlete(state, selection);
        }
        vi.mocked(competitionRepository.findById).mockImplementation(async () => state);
        vi.mocked(competitionRepository.save).mockClear();
        vi.mocked(competitionRepository.save).mockImplementation(async (updated) => {
          state = updated;
        });
        vi.mocked(competitionRepository.findActive).mockResolvedValue(state);
        stored = null;
        vi.mocked(commandBus.execute).mockClear();
        await service.pause({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID, pausedAt: new Date() });
        const resume = {
          competitionId: COMPETITION_ID,
          interruptionId: INTERRUPTION_ID,
          timerStartAt: new Date(),
          authorizedRemainingSeconds: 240,
          unlimitedSightingShots: operation === 'resumeMatch',
        };
        await service.resume(resume);
        const resumedInput = vi.mocked(commandBus.execute).mock.lastCall![1] as SwitchModeInput;
        expect(resumedInput.mode.value).toBe(operation === 'resumeMatch' ? 'SIGHTING' : expected);
        if (operation !== 'resume') {
          vi.mocked(commandBus.execute).mockClear();
          if (operation === 'resumeMatch')
            await service.resumeMatch({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID });
        }
        expect(commandBus.execute).toHaveBeenCalledExactlyOnceWith(
          expect.anything(),
          expect.objectContaining({
            sessionId: state.sessionId,
            preserveSeries: true,
            mode: expect.objectContaining({
              value: operation === 'resumeMatch' && count === 0 ? 'SIGHTING' : expected,
            }),
          }),
        );
        expect(state.athleteTargetMode).toBe(operation === 'resumeMatch' && count === 0 ? 'SIGHTING' : selection);
        expect(competitionRepository.save).toHaveBeenCalledTimes(operation === 'resumeMatch' && count === 0 ? 1 : 0);
      }
    },
  );

  it('clears a completed timer override so later broadcast commands can proceed', async () => {
    await service.pause({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      pausedAt: new Date('2026-08-31T01:00:00.000Z'),
    });
    await service.resume({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      timerStartAt: new Date(),
      authorizedRemainingSeconds: 240,
      unlimitedSightingShots: false,
    });

    eventBus.emit({
      type: 'TimerExpired',
      timestamp: Date.now(),
      aggregateId: COMPETITION_ID,
      stageIndex: 1,
    });
    expect(service.get(COMPETITION_ID)).toBeNull();
  });

  it('holds a previously running authorization under a fresh adoptable UUID', async () => {
    await service.pause({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID, pausedAt: new Date() });
    await service.resume({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      timerStartAt: new Date(),
      authorizedRemainingSeconds: 540,
      unlimitedSightingShots: true,
    });
    vi.clearAllMocks();
    const active = (await competitionRepository.findById(COMPETITION_ID))!;
    await service.holdAfterRestart(active, 430, true);
    const held = service.get(COMPETITION_ID)!;
    expect(held).toMatchObject({ status: 'PAUSED', restartHold: true, capturedRemainingSeconds: 430 });
    expect(held.interruptionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(held.interruptionId).not.toBe(INTERRUPTION_ID);
    expect(timerService.resumeAt).not.toHaveBeenCalled();
    expect(commandBus.execute).not.toHaveBeenCalled();
    await expect(
      service.resume({
        competitionId: COMPETITION_ID,
        interruptionId: held.interruptionId,
        timerStartAt: new Date(),
        authorizedRemainingSeconds: 500,
        unlimitedSightingShots: false,
      }),
    ).rejects.toThrow('official Lane pause');
    await expect(
      service.resumeMatch({ competitionId: COMPETITION_ID, interruptionId: held.interruptionId }),
    ).rejects.toThrow('official Lane pause');
    // Repeated boots must not accidentally turn a Lane marker into an official grant.
    await service.holdAfterRestart(active, 400, false);
    expect(service.get(COMPETITION_ID)).toMatchObject({
      interruptionId: held.interruptionId,
      restartHold: true,
      capturedRemainingSeconds: 430,
    });
    await service.pause({ competitionId: COMPETITION_ID, interruptionId: held.interruptionId, pausedAt: new Date() });
    expect(service.get(COMPETITION_ID)?.restartHold).toBe(true);
    const adopted = await service.pause({
      competitionId: COMPETITION_ID,
      interruptionId: INTERRUPTION_ID,
      pausedAt: new Date(),
    });
    expect(adopted).toMatchObject({
      interruptionId: INTERRUPTION_ID,
      restartHold: false,
      capturedRemainingSeconds: 430,
    });
    await expect(
      service.resumeMatch({ competitionId: COMPETITION_ID, interruptionId: held.interruptionId }),
    ).rejects.toThrow('does not match');
    await expect(
      service.pause({ competitionId: COMPETITION_ID, interruptionId: 'other-case', pausedAt: new Date() }),
    ).rejects.toThrow('already handling');
  });

  it.each(['PAUSED', 'RESUME_PENDING'] as const)('keeps an open %s official case on restart', async (status) => {
    await service.pause({ competitionId: COMPETITION_ID, interruptionId: INTERRUPTION_ID, pausedAt: new Date() });
    let failure = Promise.resolve('PAUSED');
    if (status === 'RESUME_PENDING') {
      vi.mocked(timerService.resumeAt).mockRejectedValueOnce(new Error('interrupted'));
      failure = service
        .resume({
          competitionId: COMPETITION_ID,
          interruptionId: INTERRUPTION_ID,
          timerStartAt: new Date(),
          authorizedRemainingSeconds: 500,
          unlimitedSightingShots: false,
        })
        .then(
          () => 'unexpected success',
          (error: Error) => error.message,
        );
    }
    expect(await failure).toBe(status === 'RESUME_PENDING' ? 'interrupted' : 'PAUSED');
    const active = (await competitionRepository.findById(COMPETITION_ID))!;
    await service.holdAfterRestart(active, 200, true);
    expect(service.get(COMPETITION_ID)).toMatchObject({
      interruptionId: INTERRUPTION_ID,
      status: 'PAUSED',
      restartHold: false,
    });
    await expect(
      service.resume({
        competitionId: COMPETITION_ID,
        interruptionId: INTERRUPTION_ID,
        timerStartAt: new Date(),
        authorizedRemainingSeconds: 300,
        unlimitedSightingShots: false,
      }),
    ).resolves.toMatchObject({ status: 'RUNNING_MATCH' });
  });
});
