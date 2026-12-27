// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { bindCompetitionEvents } from '@/main/composition/bindCompetitionEvents';
import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { P25 } from '@/main/modules/competition/domain/competitionTypes';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import { LaneTimerService } from '@/main/modules/competition/infra/LaneTimerService';
import { CompetitionInterruptionService, LaneInterruptionRecord } from '@/main/modules/competition-interruption';
import { LocalCompetitionInterruptionRepository } from '@/main/modules/competition-interruption/infra/LocalCompetitionInterruptionRepository';
import { SessionContextCache } from '@/main/modules/connection/infra/SessionContextCache';
import { DirectorMembership } from '@/main/modules/lane-assignment';
import {
  QualificationRecoveryService,
  type StartQualificationRecoveryRunInput,
} from '@/main/modules/qualification-recovery';
import { SqliteQualificationRecoveryRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryRepository';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Shot } from '@/main/modules/session/domain/Shot';
import { TimedTargetSequenceService } from '@/main/modules/timed-target';
import type { ITimedTargetControl } from '@/main/modules/timed-target';
import { SqliteTimedTargetSequenceRepository } from '@/main/modules/timed-target/infra/SqliteTimedTargetSequenceRepository';
import { TypedEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';
import { ActiveRunStartup } from '@/main/startup/restoreActiveRun';

import { buildSession } from '../../../../helpers/factories';
import {
  createMockCompetitionRepository,
  createMockStorage,
  createMockSessionRepository,
  createMockCommandBus,
} from '../../../../helpers/mockDependencies';

describe('QualificationRecoveryService', () => {
  let db: Database.Database;
  let eventBus: TypedEventBus;
  let timedTarget: TimedTargetSequenceService;
  let recovery: QualificationRecoveryService;
  let competition: CompetitionState;
  let competitionRepository: ICompetitionRepository;
  let interruption: LaneInterruptionRecord;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-03T00:00:00.000Z'));
    db = createSqliteDb(':memory:');
    eventBus = new TypedEventBus();
    competition = CompetitionState.create('competition-1', 'session-1', P25.config)
      .startStage()
      .expireTimer()
      .advanceToNextStage()
      .startNextSeries()
      .recordShotInSeries()
      .recordShotInSeries()
      .recordShotInSeries();
    competitionRepository = createMockCompetitionRepository('unconfigured');
    vi.mocked(competitionRepository.findById).mockResolvedValue(competition);
    vi.mocked(competitionRepository.findActive).mockResolvedValue(competition);
    interruption = LaneInterruptionRecord.create({
      competitionId: competition.id,
      interruptionId: 'interruption-1',
      status: 'PAUSED',
      pausedAt: new Date('2026-09-02T23:40:00.000Z'),
      capturedAt: new Date('2026-09-02T23:40:00.100Z'),
      capturedRemainingSeconds: 0,
      capturedTotalSeconds: 0,
    });
    timedTarget = new TimedTargetSequenceService(new SqliteTimedTargetSequenceRepository(db), {
      publish: (state) =>
        eventBus.emit({
          type: 'TimedTargetSequenceChanged',
          timestamp: Date.now(),
          aggregateId: state.competitionId,
          state,
        }),
    });
    recovery = new QualificationRecoveryService(
      new SqliteQualificationRecoveryRepository(db),
      competitionRepository,
      { get: () => interruption },
      timedTarget,
      eventBus,
    );
  });

  afterEach(() => {
    timedTarget.dispose();
    db.close();
    vi.useRealTimers();
  });

  function precisionCompletionInput(): StartQualificationRecoveryRunInput {
    return {
      runId: 'run-1',
      decisionId: 'decision-1',
      interruptionId: interruption.interruptionId,
      competitionId: competition.id,
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
      expectedSeriesShotLimit: 5,
      expectedRecordedShots: 3,
      authorization: {
        phase: 'SERIES_RECOVERY',
        seriesRecovery: {
          treatment: 'COMPLETE_REMAINING_SHOTS',
          shotsToFire: 2,
          execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48, totalSeconds: 96 },
        },
      },
      loadAt: new Date('2026-09-03T00:00:03.000Z'),
      officialName: 'Jury Member',
      decisionRuleReference: '8.8.1(c-d)',
      decidedAt: new Date('2026-09-03T00:00:00.000Z'),
    };
  }

  it('cancels a restored running recovery through the existing PAUSED binding after restart', async () => {
    await recovery.start(precisionCompletionInput());
    timedTarget.dispose();
    const events = new TypedEventBus();
    const storage = createMockStorage();
    const sessions = createMockSessionRepository();
    vi.mocked(sessions.findById).mockResolvedValue(buildSession());
    const pauses = new LocalCompetitionInterruptionRepository(storage);
    pauses.save(interruption);
    const timer = new LaneTimerService(competitionRepository, events, storage);
    const restoredPauses = new CompetitionInterruptionService(
      pauses,
      competitionRepository,
      timer,
      createMockCommandBus(),
      events,
      sessions,
    );
    const restoredTiming = new TimedTargetSequenceService(new SqliteTimedTargetSequenceRepository(db), {
      publish: (state) =>
        events.emit({
          type: 'TimedTargetSequenceChanged',
          timestamp: Date.now(),
          aggregateId: state.competitionId,
          state,
        }),
    });
    const restoredRecovery = new QualificationRecoveryService(
      new SqliteQualificationRecoveryRepository(db),
      competitionRepository,
      restoredPauses,
      restoredTiming,
      events,
    );
    const unbind = bindCompetitionEvents(events, restoredTiming);
    const membership = new DirectorMembership(storage, events);
    membership.setCompetitionId(competition.id);
    const startup = new ActiveRunStartup({
      competitions: competitionRepository,
      sessions,
      membership,
      timer,
      interruptions: restoredPauses,
      context: new SessionContextCache(events),
      safetyStopped: () => false,
      safetyCompetitionId: () => null,
      transferPending: () => false,
      createCompetition: vi.fn(),
      setAsideActiveRun: vi.fn(),
      restoreIndependentWorkflows: () => {
        restoredTiming.restore();
        restoredRecovery.restoreActive();
      },
      stopIndependentWorkflows: () => restoredTiming.dispose(),
    });
    expect(await startup.restore()).toMatchObject({ status: 'READY' });
    expect(restoredTiming.getState(competition.id)?.phase).toBe('CANCELLED');
    expect(restoredRecovery.getLatest(competition.id)?.status).toBe('CANCELLED');
    expect(restoredPauses.get(competition.id)).toMatchObject({
      status: 'PAUSED',
      interruptionId: interruption.interruptionId,
    });
    restoredTiming.dispose();
    unbind();
  });

  it('starts an isolated 48-second-per-shot run and never changes the ordinary series', async () => {
    const changed: string[] = [];
    eventBus.on('QualificationRecoveryChanged', (event) => changed.push(event.state.status));

    const started = await recovery.start(precisionCompletionInput());

    expect(started).toMatchObject({
      status: 'RUNNING',
      expectedRecordedShots: 3,
      executionProgramId: 'P25_MATCH_PRECISION_240',
      shots: [],
    });
    expect(timedTarget.getState(competition.id)).toMatchObject({
      executionContext: {
        shotDisposition: 'ISOLATED',
        owner: 'qualification-recovery',
        referenceId: 'run-1',
      },
      exposureCount: 1,
    });
    expect(competition.seriesShotCount).toBe(3);

    await vi.advanceTimersByTimeAsync(70_100);
    const firedAt = new Date();
    const decision = timedTarget.tryAcceptShot({
      competitionId: competition.id,
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
      targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
      observationId: 'observation-1',
      firedAt,
    });
    const shot = Shot.create({
      impactPoint: new ImpactPoint(1, 1),
      score: new Score(100),
      mode: Mode.sighting(),
      timestamp: firedAt,
      shotNumber: 1,
      seriesNumber: 0,
      innerTen: false,
      sourceObservationId: 'observation-1',
    });
    eventBus.emit({
      type: 'ShotRecorded',
      timestamp: Date.now(),
      aggregateId: competition.sessionId,
      shot,
      scoringMode: 'RING',
      acquisitionContext: decision.executionContext,
    });

    expect(recovery.get('run-1')?.shots).toMatchObject([{ shotId: shot.id, observationId: 'observation-1' }]);
    await vi.advanceTimersByTimeAsync(100_000);
    expect(recovery.get('run-1')).toMatchObject({ status: 'COMPLETED', shots: [{ shotId: shot.id }] });
    expect(changed).toContain('RUNNING');
    expect(changed.at(-1)).toBe('COMPLETED');
    expect(competitionRepository.save).not.toHaveBeenCalled();
  });

  it('starts an independently authorized extra sighting run', async () => {
    const input: StartQualificationRecoveryRunInput = {
      ...precisionCompletionInput(),
      authorization: { phase: 'EXTRA_SIGHTING', shotsToFire: 5 },
    };

    await recovery.start(input);

    expect(timedTarget.getState(competition.id)).toMatchObject({
      purpose: 'SIGHTING',
      programId: 'P25_SIGHTING_PRECISION_240',
      executionContext: { referenceId: 'run-1' },
    });
  });

  it('checks the completed sighting run and pause from durable Lane evidence after restart', async () => {
    const input = precisionCompletionInput();
    await recovery.start({ ...input, runId: 'sighting-1', authorization: { phase: 'EXTRA_SIGHTING', shotsToFire: 5 } });
    await vi.advanceTimersByTimeAsync(320_000);
    const completed = recovery.get('sighting-1')!;
    expect(completed.status).toBe('COMPLETED');
    const authorization = {
      ...input.authorization,
      sightingPrerequisite: { runId: 'sighting-1', minimumPauseSeconds: 60 },
    };
    const restored = new QualificationRecoveryService(
      new SqliteQualificationRecoveryRepository(db),
      competitionRepository,
      { get: () => interruption },
      timedTarget,
      eventBus,
    );
    const boundary = completed.terminalAt!.getTime() + 60_000;
    await expect(restored.start({ ...input, authorization, loadAt: new Date(boundary - 1) })).rejects.toThrow(
      'pause after sighting',
    );
    await expect(
      restored.start({ ...input, authorization, decisionId: 'another-decision', loadAt: new Date(boundary) }),
    ).rejects.toThrow('matching completed Lane evidence');
    await expect(restored.start({ ...input, authorization, loadAt: new Date(boundary) })).resolves.toMatchObject({
      status: 'RUNNING',
    });
  });

  it('is idempotent for the same run and rejects reuse with another authorization', async () => {
    const input = precisionCompletionInput();
    const first = await recovery.start(input);
    await expect(recovery.start(input)).resolves.toEqual(first);
    await expect(
      recovery.start({
        ...input,
        authorization: { phase: 'EXTRA_SIGHTING', shotsToFire: 5 },
      }),
    ).rejects.toThrow('different authorization');
  });

  it('replays the winner of concurrent identical authorizations without starting timing twice', async () => {
    const input = precisionCompletionInput();
    const start = vi.spyOn(timedTarget, 'start');
    const [first, retry] = await Promise.all([recovery.start(input), recovery.start(input)]);
    expect(retry).toEqual(first);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('keeps a concurrent authorization from eclipsing the run that already started', async () => {
    const input = precisionCompletionInput();
    const first = recovery.start(input);
    const second = recovery.start({ ...input, runId: 'run-2' });

    await expect(first).resolves.toMatchObject({ status: 'RUNNING' });
    await expect(second).rejects.toThrow('run-1 is still active');
    expect(recovery.get('run-2')).toBeNull();
    expect(recovery.getLatest(competition.id)).toMatchObject({ runId: 'run-1', status: 'RUNNING' });
  });

  it('rechecks the firing permit after the competition lookup before recording a run', async () => {
    let stopped = false;
    const pending = recovery.start(precisionCompletionInput(), () => {
      if (stopped) throw new Error('Safety stop');
    });
    stopped = true;
    await expect(pending).rejects.toThrow('Safety stop');
    expect(recovery.get('run-1')).toBeNull();
    expect(timedTarget.getState()).toBeNull();
  });

  it('closes the audit run without arming the target if the start notification triggers STOP', async () => {
    let stopped = false;
    eventBus.on('QualificationRecoveryChanged', ({ state }) => {
      if (state.status === 'RUNNING') stopped = true;
    });
    await expect(
      recovery.start(precisionCompletionInput(), () => {
        if (stopped) throw new Error('Safety stop');
      }),
    ).rejects.toThrow('Safety stop');
    expect(recovery.get('run-1')).toMatchObject({
      status: 'CANCELLED',
      terminalReason: expect.stringContaining('Safety stop'),
    });
    expect(timedTarget.getState()).toBeNull();
  });

  it('rejects a resume during the competition lookup before recording a recovery run', async () => {
    const pending = recovery.start(precisionCompletionInput());
    interruption = interruption.resumeMatch();

    await expect(pending).rejects.toThrow('requires a PAUSED interruption');
    expect(recovery.get('run-1')).toBeNull();
    expect(timedTarget.getState()).toBeNull();
  });

  it.each([
    { change: { interruptionId: 'earlier' }, reason: 'does not match the Lane record' },
    { change: { stageIndex: 0 }, reason: 'Recovery context 0:0 does not match Lane 1:0' },
    { change: { seriesIndex: 1 }, reason: 'Recovery context 1:1 does not match Lane 1:0' },
    { change: { expectedMatchProgramId: 'other' }, reason: 'Recovery program other does not match Lane' },
    { change: { expectedSeriesShotLimit: 6 }, reason: 'Recovery shot limit 6 does not match Lane 5' },
    { change: { expectedRecordedShots: 2 }, reason: 'Recovery recorded-shot count 2 does not match Lane 3' },
    { change: { loadAt: new Date('2026-09-02T23:59:59.999Z') }, reason: 'LOAD cannot precede the official decision' },
  ])('keeps the audit log and timer untouched when $reason', async ({ change, reason }) => {
    await expect(recovery.start({ ...precisionCompletionInput(), ...change })).rejects.toThrow(reason);
    expect(recovery.get('run-1')).toBeNull();
    expect(timedTarget.getState()).toBeNull();
  });

  it('checks sighting evidence, interruption and competition in that order after a lookup', async () => {
    vi.mocked(competitionRepository.findById).mockResolvedValue(null);
    const input = precisionCompletionInput();
    const missing = { ...input, interruptionId: 'earlier' };
    const withPause = (minimumPauseSeconds: number) => ({
      ...missing,
      authorization: {
        ...input.authorization,
        sightingPrerequisite: { runId: 'unrecorded', minimumPauseSeconds },
      },
    });
    await expect(recovery.start(withPause(-1))).rejects.toThrow('sighting pause must be a non-negative integer');
    await expect(recovery.start(withPause(0))).rejects.toThrow('no matching completed Lane evidence');
    await expect(recovery.start(missing)).rejects.toThrow('does not match the Lane record');
    await expect(recovery.start(input)).rejects.toThrow('Competition not found');
    expect(recovery.get(input.runId)).toBeNull();
    expect(timedTarget.getState()).toBeNull();
  });

  it('requires a scored qualification series, its timing program and its target profile', async () => {
    const { config } = competition;
    const input = precisionCompletionInput();
    const reject = async (state: CompetitionState, reason: string) => {
      vi.mocked(competitionRepository.findById).mockResolvedValueOnce(state);
      await expect(recovery.start(input)).rejects.toThrow(reason);
    };
    const withConfig = (changes: Partial<typeof config>) =>
      CompetitionState.reconstruct({ ...competition, config: { ...config, ...changes } });
    await reject(CompetitionState.create(competition.id, competition.sessionId, config), 'competition phase IDLE');
    await reject(withConfig({ round: 'FINAL' }), 'requires a Qualification competition');
    await reject(
      withConfig({ stages: config.stages.map((stage) => ({ ...stage, scored: false })) }),
      'requires a scored stage',
    );
    await reject(withConfig({ timedTarget: undefined }), 'no Qualification timed-target recovery capability');
    await reject(withConfig({ timedTarget: { ...config.timedTarget!, programs: [] } }), 'program not found');
    await reject(
      withConfig({
        targetProfileId: undefined,
        stages: config.stages.map((stage) => ({ ...stage, targetProfileId: undefined })),
      }),
      'no target scoring profile',
    );
    expect(recovery.get(input.runId)).toBeNull();
    expect(timedTarget.getState()).toBeNull();
  });

  it('checks the remaining shot count before preparing the timing sequence', async () => {
    const input = precisionCompletionInput();
    const authorization = {
      phase: 'SERIES_RECOVERY',
      seriesRecovery: {
        treatment: 'COMPLETE_REMAINING_SHOTS',
        shotsToFire: 3,
        execution: { mode: 'SECONDS_PER_SHOT', secondsPerShot: 48, totalSeconds: 144 },
      },
    } as const;
    await expect(recovery.start({ ...input, authorization })).rejects.toThrow('must fire the 2 remaining shot(s)');
    expect(recovery.get(input.runId)).toBeNull();
    expect(timedTarget.getState()).toBeNull();
  });

  it('records a compensating cancellation when the timing adapter cannot start', async () => {
    const failingTimedTarget = {
      start: vi.fn(() => {
        throw new Error('target driver unavailable');
      }),
      cancel: vi.fn(),
      getState: vi.fn().mockReturnValue(null),
      tryAcceptShot: vi.fn(),
      recordUnload: vi.fn(),
      restore: vi.fn(),
      dispose: vi.fn(),
      enforcementMode: 'REQUIRED',
    } satisfies ITimedTargetControl;
    const service = new QualificationRecoveryService(
      new SqliteQualificationRecoveryRepository(db),
      competitionRepository,
      { get: () => interruption },
      failingTimedTarget,
      eventBus,
    );

    await expect(service.start({ ...precisionCompletionInput(), runId: 'run-failed' })).rejects.toThrow(
      'target driver unavailable',
    );
    expect(service.get('run-failed')).toMatchObject({
      status: 'CANCELLED',
      terminalReason: 'Timing start failed: target driver unavailable',
    });
  });
});
