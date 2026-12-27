// SPDX-License-Identifier: Apache-2.0
import type { TimedTargetProgram } from '@sasakiuri/saika-rules';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TimedTargetSequenceService } from '@/main/modules/timed-target/application/TimedTargetSequenceService';
import type { TimedTargetState } from '@/main/modules/timed-target/domain/ITimedTargetControl';
import { BoundedShotTimingPolicy } from '@/main/modules/timed-target/domain/ShotTimingPolicy';
import { SqliteTimedTargetSequenceRepository } from '@/main/modules/timed-target/infra/SqliteTimedTargetSequenceRepository';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

const program: TimedTargetProgram = {
  id: 'MATCH_4',
  label: '4 second series',
  purpose: 'MATCH',
  ruleReference: '6.4.13',
  loadPreparationSeconds: 60,
  attentionDelayMilliseconds: 7_000,
  attentionToleranceMilliseconds: 100,
  betweenExposuresMilliseconds: 0,
  minimumPauseAfterSeconds: 60,
  exposures: [
    {
      nominalDurationMilliseconds: 4_000,
      signalExtensionMilliseconds: 100,
      recordingAfterTimeMilliseconds: 200,
      maximumShots: 5,
    },
  ],
};

describe('TimedTargetSequenceService', () => {
  let db: Database.Database;
  let states: TimedTargetState[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-09-03T00:00:00.000Z'));
    db = createSqliteDb(':memory:');
    states = [];
  });

  afterEach(() => {
    db.close();
    vi.useRealTimers();
  });

  function createService(mode: 'DISABLED' | 'ADVISORY' | 'REQUIRED' = 'REQUIRED') {
    return new TimedTargetSequenceService(
      new SqliteTimedTargetSequenceRepository(db),
      { publish: (state) => states.push(state) },
      mode,
    );
  }

  function start(service: TimedTargetSequenceService) {
    return service.start({
      sequenceId: '00000000-0000-4000-8000-000000000001',
      competitionId: '00000000-0000-4000-8000-000000000002',
      program,
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
      loadAt: new Date('2026-09-03T00:00:03.000Z'),
    });
  }

  it('preserves uncertain timing for review without consuming a shot slot or extending the schedule', () => {
    const repository = new SqliteTimedTargetSequenceRepository(db);
    const service = new TimedTargetSequenceService(
      repository,
      { publish: () => {} },
      'REQUIRED',
      undefined,
      undefined,
      new BoundedShotTimingPolicy(() => ({
        mode: 'BOUNDED',
        maximumReceiptDelayMilliseconds: 300,
        clockUncertaintyMilliseconds: 20,
      })),
    );
    const state = start(service);
    const input = {
      competitionId: state.competitionId,
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'MATCH_4',
      targetProfileId: 'rapid',
      observationId: 'held',
      firedAt: new Date('2026-09-03T00:01:14.450Z'),
      timestampSource: 'LANE_RECEIPT' as const,
    };
    expect(service.tryAcceptShot(input)).toMatchObject({
      allowed: false,
      timingReviewRequired: true,
      reason: expect.stringContaining('maximumReceiptDelayMs=300'),
    });
    expect(repository.findBySequenceId(state.sequenceId)?.acceptedShots).toHaveLength(0);
    expect(
      service.tryAcceptShot({ ...input, observationId: 'certain', firedAt: new Date('2026-09-03T00:01:11.000Z') }),
    ).toMatchObject({ allowed: true, timingEvidence: expect.stringContaining('source=LANE_RECEIPT') });
    expect(repository.findBySequenceId(state.sequenceId)?.acceptedShots).toHaveLength(1);
    expect(repository.findBySequenceId(state.sequenceId)?.schedule.completesAt).toEqual(state.completesAt);
    service.cancel({ sequenceId: state.sequenceId, reason: 'STOP' });
    expect(service.tryAcceptShot({ ...input, observationId: 'cancelled' })).toMatchObject({
      allowed: false,
      reason: expect.stringContaining('cancelled'),
    });
    service.dispose();
  });

  it.each(['start', 'retry', 'refresh'])(
    'returns the published completion when the clock advances during %s',
    (action) => {
      const now = vi.fn(() => new Date());
      const service = new TimedTargetSequenceService(
        new SqliteTimedTargetSequenceRepository(db),
        { publish: (state) => states.push(state) },
        'REQUIRED',
        {
          now,
          setTimeout: (callback, delay) => setTimeout(callback, delay),
          clearTimeout: (timer) => clearTimeout(timer),
        },
      );
      if (action !== 'start') start(service);
      now.mockReturnValue(new Date('2026-09-03T00:01:14.300Z'));
      if (action !== 'retry') now.mockReturnValueOnce(new Date('2026-09-03T00:01:14.299Z'));

      const state = action === 'refresh' ? service.getState() : start(service);

      expect(states.at(-1)).toMatchObject({
        phase: 'COMPLETE',
        shotWindowOpen: false,
        terminalReason: expect.any(String),
      });
      expect(state).toEqual(states.at(-1));
      expect(service.getState()).toEqual(state);
      expect(vi.getTimerCount()).toBe(0);
      service.dispose();
    },
  );

  it.each(['read', 'cancel', 'shot'] as const)(
    'records and publishes completion once if a %s arrives before the overdue transition callback',
    async (action) => {
      const service = createService();
      const first = start(service);
      vi.setSystemTime(first.completesAt);

      const observe = {
        cancel: () => {
          expect(() => service.cancel({ sequenceId: first.sequenceId, reason: 'Late cancellation' })).toThrow(
            'A completed timed target sequence cannot be cancelled',
          );
        },
        shot: () => {
          // A late delivery still uses the recorded shot time.
          const decision = service.tryAcceptShot({
            competitionId: first.competitionId,
            stageIndex: 1,
            seriesIndex: 0,
            expectedMatchProgramId: program.id,
            targetProfileId: first.targetProfileId,
            observationId: 'last-shot',
            firedAt: new Date(first.completesAt.getTime() - 1),
          });
          expect(decision?.allowed).toBe(true);
        },
        read: () => {
          expect(service.getState()?.phase).toBe('COMPLETE');
        },
      };
      observe[action]();

      expect(states.at(-1)).toMatchObject({ phase: 'COMPLETE', terminalReason: expect.any(String) });
      const repository = new SqliteTimedTargetSequenceRepository(db);
      expect(repository.findBySequenceId(first.sequenceId)?.terminalStatus).toBe('COMPLETED');
      expect(vi.getTimerCount()).toBe(0);
      expect(service.getState()?.phase).toBe('COMPLETE');
      expect(start(service).phase).toBe('COMPLETE');
      await vi.advanceTimersByTimeAsync(5000);
      expect(states.filter((state) => state.phase === 'COMPLETE')).toHaveLength(1);
    },
  );

  it('does not spin every millisecond for a LOAD beyond the maximum Node timeout', async () => {
    const service = createService();
    const loadAt = new Date(Date.now() + 2_147_483_647 + 500);
    service.start({
      sequenceId: 'long-wait',
      competitionId: 'competition',
      program,
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_2026',
      loadAt,
    });
    await vi.advanceTimersByTimeAsync(1);
    expect(states.map((state) => state.phase)).toEqual(['ARMED']);
    await vi.advanceTimersByTimeAsync(2_147_483_647);
    expect(states.at(-1)?.phase).toBe('ARMED');
    await vi.advanceTimersByTimeAsync(499);
    expect(states.at(-1)?.phase).toBe('LOAD');
    service.dispose();
  });

  it('does not arm a new timeout after a listener cancels the initial signal', () => {
    const service = new TimedTargetSequenceService(new SqliteTimedTargetSequenceRepository(db), {
      publish(state) {
        states.push(state);
        if (state.phase === 'ARMED') service.cancel({ sequenceId: state.sequenceId, reason: 'STOP' });
      },
    });
    start(service);
    expect(states.map((state) => state.phase)).toEqual(['ARMED', 'CANCELLED']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drives absolute LOAD, ATTENTION, GREEN, after-time and COMPLETE states', async () => {
    const service = createService();
    expect(start(service).phase).toBe('ARMED');

    await vi.advanceTimersByTimeAsync(3_000);
    expect(states.at(-1)?.phase).toBe('LOAD');
    await vi.advanceTimersByTimeAsync(60_000);
    expect(states.at(-1)?.phase).toBe('ATTENTION');
    await vi.advanceTimersByTimeAsync(7_000);
    expect(states.at(-1)).toMatchObject({ phase: 'FIRING', signal: 'GREEN', shotWindowOpen: true });
    await vi.advanceTimersByTimeAsync(4_100);
    expect(states.at(-1)).toMatchObject({ phase: 'AFTER_TIME', signal: 'RED', shotWindowOpen: true });
    await vi.advanceTimersByTimeAsync(200);
    expect(states.at(-1)).toMatchObject({ phase: 'COMPLETE', signal: 'RED', shotWindowOpen: false });

    const events = db
      .prepare('SELECT event_type FROM timed_target_sequence_events ORDER BY recorded_at, rowid')
      .all() as Array<{ event_type: string }>;
    expect(events.map((entry) => entry.event_type)).toEqual(['STARTED', 'COMPLETED']);
  });

  it('accepts at most the configured shots during green and the 200ms EST after-time', () => {
    const service = createService();
    start(service);
    vi.setSystemTime(new Date('2026-09-03T00:01:14.150Z'));

    for (let index = 0; index < 5; index += 1) {
      expect(
        service.tryAcceptShot({
          competitionId: '00000000-0000-4000-8000-000000000002',
          stageIndex: 1,
          seriesIndex: 0,
          expectedMatchProgramId: 'MATCH_4',
          targetProfileId: 'rapid',
          observationId: `observation-${index}`,
          firedAt: new Date(),
        }).allowed,
      ).toBe(true);
    }
    expect(
      service.tryAcceptShot({
        competitionId: '00000000-0000-4000-8000-000000000002',
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'MATCH_4',
        targetProfileId: 'rapid',
        observationId: 'observation-extra',
        firedAt: new Date(),
      }),
    ).toMatchObject({ allowed: false, reason: expect.stringContaining('maximum of 5') });
  });

  it.each([
    ['MATCH', 'REQUIRED'],
    ['SIGHTING', 'REQUIRED'],
    ['MATCH', 'ADVISORY'],
    ['MATCH', 'DISABLED'],
  ] as const)('never uses a %s exposure to authorize or account for a shoot-off in %s mode', (purpose, mode) => {
    const service = createService(mode);
    const state = service.start({
      sequenceId: '00000000-0000-4000-8000-000000000001',
      competitionId: '00000000-0000-4000-8000-000000000002',
      program: { ...program, id: `${purpose}_4`, purpose },
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: 'preceding-profile',
      loadAt: new Date('2026-09-03T00:00:03.000Z'),
    });
    vi.setSystemTime(new Date('2026-09-03T00:01:10.100Z'));
    const decision = service.tryAcceptShot({
      competitionId: state.competitionId,
      stageIndex: state.stageIndex,
      seriesIndex: state.seriesIndex,
      expectedMatchProgramId: 'MATCH_4',
      expectedSightingProgramId: 'SIGHTING_4',
      expectedShootOffProgramId: 'SHOOT_OFF_4',
      targetProfileId: 'shoot-off-profile',
      observationId: 'shoot-off-observation',
      firedAt: new Date(),
    });

    expect(decision).toMatchObject({
      allowed: mode !== 'REQUIRED',
      purpose: 'SHOOT_OFF',
      sequenceId: null,
      exposureIndex: null,
      targetProfileId: 'shoot-off-profile',
      warning: mode === 'ADVISORY' ? decision.reason : null,
    });
    expect(decision.reason).toContain(mode === 'DISABLED' ? 'disabled' : 'SHOOT_OFF_4');
    const record = new SqliteTimedTargetSequenceRepository(db).findBySequenceId(state.sequenceId);
    expect(record?.acceptedShots).toHaveLength(0);
    service.dispose();
  });

  it('matches a shoot-off sequence only against its independently supplied program ID', () => {
    const service = createService();
    service.start({
      sequenceId: '00000000-0000-4000-8000-000000000001',
      competitionId: '00000000-0000-4000-8000-000000000002',
      program: { ...program, id: 'SHOOT_OFF_4', purpose: 'SHOOT_OFF' },
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: 'rapid-final',
      loadAt: new Date('2026-09-03T00:00:03.000Z'),
    });
    vi.setSystemTime(new Date('2026-09-03T00:01:10.100Z'));

    expect(
      service.tryAcceptShot({
        competitionId: '00000000-0000-4000-8000-000000000002',
        stageIndex: 1,
        seriesIndex: 0,
        expectedMatchProgramId: 'MATCH_4',
        expectedShootOffProgramId: 'SHOOT_OFF_4',
        targetProfileId: 'rapid-final',
        observationId: 'shoot-off-observation',
        firedAt: new Date(),
      }),
    ).toMatchObject({ allowed: true, purpose: 'SHOOT_OFF', targetProfileId: 'rapid-final' });
  });

  it.each(['DISABLED', 'ADVISORY', 'REQUIRED'] as const)(
    'keeps isolated context and only appends newly accepted shots in %s mode',
    (mode) => {
      const service = createService(mode);
      const executionContext = {
        shotDisposition: 'ISOLATED' as const,
        owner: 'qualification-recovery',
        referenceId: '00000000-0000-4000-8000-000000000099',
      };
      const state = service.start({
        sequenceId: '00000000-0000-4000-8000-000000000001',
        competitionId: '00000000-0000-4000-8000-000000000002',
        program,
        stageIndex: 1,
        seriesIndex: 0,
        targetProfileId: 'rapid',
        loadAt: new Date('2026-09-03T00:00:03.000Z'),
        executionContext,
      });

      const input = {
        competitionId: state.competitionId,
        stageIndex: state.stageIndex,
        seriesIndex: state.seriesIndex,
        targetProfileId: state.targetProfileId,
        expectedMatchProgramId: state.programId,
        observationId: 'isolated-observation',
        firedAt: new Date('2026-09-03T00:01:10.100Z'),
      };
      const published = states.length;
      const mismatch = service.tryAcceptShot({ ...input, expectedMatchProgramId: 'other' });
      expect(mismatch).toMatchObject({ executionContext, allowed: mode !== 'REQUIRED', exposureIndex: null });
      expect(mismatch.reason).toContain(mode === 'DISABLED' ? 'disabled' : 'does not match');
      expect(states).toHaveLength(published);
      const accepted = service.tryAcceptShot(input);
      expect(accepted).toMatchObject({
        allowed: true,
        executionContext,
        exposureIndex: mode === 'DISABLED' ? null : 0,
      });
      const repeated = service.tryAcceptShot(input);
      expect(repeated).toMatchObject({ allowed: true, executionContext });
      expect(repeated.reason).toContain(mode === 'DISABLED' ? 'disabled' : 'already accepted');
      expect(states).toHaveLength(published + (mode === 'DISABLED' ? 0 : 1));
      const record = new SqliteTimedTargetSequenceRepository(db).findBySequenceId(state.sequenceId);
      expect(record?.acceptedShots).toHaveLength(mode === 'DISABLED' ? 0 : 1);
      service.dispose();
    },
  );

  it('round-trips an opaque isolated-acquisition owner without interpreting it', () => {
    const service = createService();
    const executionContext = {
      shotDisposition: 'ISOLATED' as const,
      owner: 'qualification-recovery',
      referenceId: '00000000-0000-4000-8000-000000000099',
    };
    const state = service.start({
      sequenceId: '00000000-0000-4000-8000-000000000001',
      competitionId: '00000000-0000-4000-8000-000000000002',
      program,
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: 'rapid',
      loadAt: new Date('2026-09-03T00:00:03.000Z'),
      executionContext,
    });
    expect(state.executionContext).toEqual(executionContext);

    vi.setSystemTime(new Date('2026-09-03T00:01:10.100Z'));
    expect(
      service.tryAcceptShot({
        competitionId: state.competitionId,
        stageIndex: state.stageIndex,
        seriesIndex: state.seriesIndex,
        expectedMatchProgramId: state.programId,
        targetProfileId: state.targetProfileId,
        observationId: 'isolated-observation',
        firedAt: new Date(),
      }),
    ).toMatchObject({ allowed: true, purpose: 'MATCH', executionContext });

    service.dispose();
    const restored = createService().getState(state.competitionId);
    expect(restored?.executionContext).toEqual(executionContext);
  });

  it('rejects an early shot in REQUIRED mode and preserves it as an advisory warning in ADVISORY mode', () => {
    const required = createService('REQUIRED');
    start(required);
    const input = {
      competitionId: '00000000-0000-4000-8000-000000000002',
      stageIndex: 1,
      seriesIndex: 0,
      expectedMatchProgramId: 'MATCH_4',
      targetProfileId: 'rapid',
      observationId: 'early',
      firedAt: new Date('2026-09-03T00:00:30.000Z'),
    };
    expect(required.tryAcceptShot(input)).toMatchObject({ allowed: false, reason: expect.stringContaining('LOAD') });

    required.dispose();
    db.close();
    db = createSqliteDb(':memory:');
    const advisory = createService('ADVISORY');
    start(advisory);
    expect(advisory.tryAcceptShot(input)).toMatchObject({ allowed: true, warning: expect.stringContaining('LOAD') });
  });

  it('cancels to RED and enforces the minimum interval before the next LOAD', () => {
    const service = createService();
    start(service);
    vi.setSystemTime(new Date('2026-09-03T00:00:20.000Z'));
    expect(
      service.cancel({
        sequenceId: '00000000-0000-4000-8000-000000000001',
        reason: 'Range interruption',
      }),
    ).toMatchObject({ phase: 'CANCELLED', signal: 'RED' });

    expect(() =>
      service.start({
        sequenceId: '00000000-0000-4000-8000-000000000003',
        competitionId: '00000000-0000-4000-8000-000000000002',
        program,
        stageIndex: 1,
        seriesIndex: 0,
        targetProfileId: 'rapid',
        loadAt: new Date('2026-09-03T00:01:19.999Z'),
      }),
    ).toThrow('Next LOAD is not permitted before 2026-09-03T00:01:20.000Z');
  });

  it('keeps the order of accepted observations across a recording clock correction', () => {
    const service = createService();
    const { sequenceId } = start(service);
    const repository = new SqliteTimedTargetSequenceRepository(db);
    for (const [index, recordedAt] of ['00:01:13', '00:01:12'].entries()) {
      repository.appendAcceptedShot({
        id: `shot-${index}`,
        sequenceId,
        observationId: `observation-${index}`,
        exposureIndex: 0,
        firedAt: new Date(`2026-09-03T00:01:1${index}.000Z`),
        recordedAt: new Date(`2026-09-03T${recordedAt}.000Z`),
      });
    }
    service.dispose();
    expect(repository.findBySequenceId(sequenceId)?.acceptedShots.map((shot) => shot.observationId)).toEqual([
      'observation-0',
      'observation-1',
    ]);
  });

  it.each(['COMPLETE', 'CANCELLED'] as const)(
    'keeps a %s sequence closed after clock correction, retry and restart',
    async (phase) => {
      const service = createService();
      const first = start(service);
      if (phase === 'CANCELLED') service.cancel({ sequenceId: first.sequenceId, reason: 'STOP' });
      await vi.advanceTimersByTimeAsync(75_000);
      expect(states.at(-1)?.phase).toBe(phase);

      // The wall clock moves back inside the original green exposure.
      vi.setSystemTime(new Date('2026-09-03T00:01:12.000Z'));
      const closed = {
        phase,
        signal: 'RED',
        shotWindowOpen: false,
        exposureIndex: null,
        nextTransitionAt: null,
      };
      expect(service.getState()).toMatchObject(closed);
      expect(start(service)).toMatchObject(closed);
      service.dispose();
      const restored = createService();
      restored.restore();
      expect(states.at(-1)).toMatchObject(closed);
      expect(vi.getTimerCount()).toBe(0);
      restored.dispose();
    },
  );

  it('restores the last sequence appended even if its recorded time precedes an older one', async () => {
    const service = createService();
    const first = start(service);
    await vi.advanceTimersByTimeAsync(75_000);
    const earlier = new Date('2026-09-02T23:59:59.000Z');
    vi.setSystemTime(earlier);
    const next = service.start({
      sequenceId: '00000000-0000-4000-8000-000000000003',
      competitionId: first.competitionId,
      program,
      stageIndex: 1,
      seriesIndex: 1,
      targetProfileId: first.targetProfileId,
      loadAt: first.nextLoadAllowedAt,
    });
    expect(service.getState(first.competitionId)?.sequenceId).toBe(next.sequenceId);
    service.dispose();
    const restored = createService();
    restored.restore();
    expect(states.at(-1)).toMatchObject({ sequenceId: next.sequenceId, phase: 'ARMED' });
    await vi.advanceTimersByTimeAsync(next.loadAt.getTime() - earlier.getTime());
    expect(states.at(-1)).toMatchObject({ sequenceId: next.sequenceId, phase: 'LOAD' });
    restored.dispose();
  });

  it('does not let a second competition take over the Lane timer while a sequence is active', async () => {
    const service = createService();
    const first = start(service);
    const next = {
      sequenceId: 'other-sequence',
      competitionId: 'other-competition',
      program,
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: first.targetProfileId,
      loadAt: new Date(first.nextLoadAllowedAt),
    };

    expect(() => service.start(next)).toThrow('still active');
    expect(service.getState(next.competitionId)).toBeNull();
    await vi.advanceTimersByTimeAsync(70_000);
    expect(states.at(-1)).toMatchObject({ sequenceId: first.sequenceId, phase: 'FIRING' });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(states.at(-1)).toMatchObject({ sequenceId: first.sequenceId, phase: 'COMPLETE' });
    expect(service.start(next)).toMatchObject({ sequenceId: next.sequenceId, phase: 'ARMED' });
    service.dispose();
  });

  function restoreOverlappingSequences() {
    const service = createService();
    const first = start(service);
    service.dispose();
    // Simulate a database written before the Lane-wide start guard.
    const repository = new SqliteTimedTargetSequenceRepository(db);
    const previous = repository.findBySequenceId(first.sequenceId)!;
    repository.appendStarted(
      {
        ...previous.schedule,
        sequenceId: 'current',
        competitionId: 'other-competition',
      },
      new Date(),
    );
    const restored = createService();
    restored.restore();
    const published = states.length;
    const expectCurrentTimer = async () => {
      expect(states).toHaveLength(published);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(states.at(-1)).toMatchObject({ sequenceId: 'current', phase: 'LOAD' });
      restored.dispose();
    };
    return { restored, first, repository, expectCurrentTimer };
  }

  it('never reactivates a superseded open record on read', async () => {
    const { restored, first, expectCurrentTimer } = restoreOverlappingSequences();
    expect(restored.getState(first.competitionId)).toBeNull();
    await expectCurrentTimer();
  });

  it('rejects a retry for a superseded open sequence', async () => {
    const { restored, expectCurrentTimer } = restoreOverlappingSequences();
    expect(() => start(restored)).toThrow('no longer current');
    await expectCurrentTimer();
  });

  it('keeps a superseded open record from accepting new shots', async () => {
    const { restored, first, repository, expectCurrentTimer } = restoreOverlappingSequences();
    const decision = restored.tryAcceptShot({
      competitionId: first.competitionId,
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: first.targetProfileId,
      observationId: 'stale',
      expectedMatchProgramId: program.id,
      firedAt: new Date('2026-09-03T00:01:11.000Z'),
    });
    expect(decision.allowed).toBe(false);
    expect(repository.findBySequenceId(first.sequenceId)?.acceptedShots).toEqual([]);
    await expectCurrentTimer();
  });

  it('cancels a superseded open record without turning the current target red', async () => {
    const { restored, first, expectCurrentTimer } = restoreOverlappingSequences();
    expect(restored.cancel({ sequenceId: first.sequenceId, reason: 'Superseded' }).phase).toBe('CANCELLED');
    await expectCurrentTimer();
  });

  it('records an elapsed sequence before handing the timer to another competition', () => {
    const service = createService();
    const first = start(service);
    vi.setSystemTime(first.nextLoadAllowedAt);
    service.start({
      sequenceId: 'other-sequence',
      competitionId: 'other-competition',
      program,
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: first.targetProfileId,
      loadAt: new Date(),
    });
    expect(states.at(-2)).toMatchObject({ sequenceId: first.sequenceId, phase: 'COMPLETE' });
    expect(states.at(-1)).toMatchObject({ sequenceId: 'other-sequence', phase: 'LOAD' });
    expect(service.getState(first.competitionId)?.phase).toBe('COMPLETE');
    expect(states.at(-1)?.sequenceId).toBe('other-sequence');
    service.dispose();
  });

  it('keeps driving the newer sequence after a retry of the completed one', async () => {
    const service = createService();
    const first = start(service);
    await vi.advanceTimersByTimeAsync(135000);
    expect(states.at(-1)?.phase).toBe('COMPLETE');
    const next = service.start({
      sequenceId: '00000000-0000-4000-8000-000000000003',
      competitionId: first.competitionId,
      program,
      stageIndex: 1,
      seriesIndex: 0,
      targetProfileId: first.targetProfileId,
      loadAt: new Date(Date.now() + 3000),
    });
    expect(start(service)).toMatchObject({ sequenceId: first.sequenceId, phase: 'COMPLETE' });
    await vi.advanceTimersByTimeAsync(3000);
    expect(states.at(-1)).toMatchObject({ sequenceId: next.sequenceId, phase: 'LOAD' });
    await vi.advanceTimersByTimeAsync(67000);
    expect(states.at(-1)).toMatchObject({ sequenceId: next.sequenceId, phase: 'FIRING' });
    service.dispose();
  });

  it('treats an identical command retry as idempotent but rejects a sequence ID collision', () => {
    const service = createService();
    const first = start(service);

    expect(start(service)).toMatchObject({ sequenceId: first.sequenceId, loadAt: first.loadAt });
    expect(() =>
      service.start({
        sequenceId: first.sequenceId,
        competitionId: first.competitionId,
        program,
        stageIndex: 1,
        seriesIndex: 1,
        targetProfileId: first.targetProfileId,
        loadAt: first.loadAt,
      }),
    ).toThrow(`Timed target sequence ID ${first.sequenceId} is already bound to a different schedule`);

    const starts = db
      .prepare("SELECT COUNT(*) AS count FROM timed_target_sequence_events WHERE event_type = 'STARTED'")
      .get() as { count: number };
    expect(starts.count).toBe(1);
  });
});
