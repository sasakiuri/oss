// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';

import { EstComplaintSignalService } from '@/main/modules/est-complaint-signal';
import { SqliteEstComplaintSignalRepository } from '@/main/modules/est-complaint-signal/infra/SqliteEstComplaintSignalRepository';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

const context = {
  competitionId: 'b2222222-2222-4222-a222-222222222222',
  sessionId: 'c3333333-3333-4333-a333-333333333333',
  participantId: 'participant-12',
  participantName: 'Test Athlete',
  startNumber: '12',
  phase: 'MATCH' as const,
  stageIndex: 1,
  seriesIndex: 2,
  seriesShotLimit: 5,
  recordedShots: 3,
  timedTargetProgramId: 'rapid-4s',
  exposureIndex: 2,
  lastShot: {
    shotId: 'd4444444-4444-4444-a444-444444444444',
    shotNumberInSeries: 3,
    firedAt: '2026-09-04T00:00:00.000Z',
    receivedAt: '2026-09-04T00:00:00.100Z',
  },
};

describe('EstComplaintSignalService', () => {
  it('restores the latest declaration after the clock moves behind an earlier clearance', () => {
    const database = createSqliteDb(':memory:');
    const repository = new SqliteEstComplaintSignalRepository(database);
    const service = new EstComplaintSignalService(repository);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const first = service.declare({ issue: 'SHOT_VALUE', context });
      service.clear({ signalId: first.signalId, clearedBy: 'Lane user' });
      vi.setSystemTime(Date.now() - 60_000);
      const latest = service.declare({ issue: 'OTHER', context });

      expect(new EstComplaintSignalService(repository).getState()).toEqual(latest);
    } finally {
      vi.useRealTimers();
      database.close();
    }
  });

  it('persists an immutable complaint snapshot and its clearance', () => {
    const database = createSqliteDb(':memory:');
    const repository = new SqliteEstComplaintSignalRepository(database);
    const service = new EstComplaintSignalService(repository);

    const active = service.declare({ issue: 'SHOT_VALUE', context, message: 'Displayed value looks wrong' });
    expect(active).toMatchObject({ status: 'ACTIVE', issue: 'SHOT_VALUE', context });
    expect(Object.isFrozen(active.context)).toBe(true);
    expect(Object.isFrozen(active.context.lastShot)).toBe(true);
    expect(() => service.declare({ issue: 'OTHER', context })).toThrow('already active');

    const cleared = service.clear({ signalId: active.signalId, clearedBy: 'Lane user' });
    expect(cleared).toMatchObject({ status: 'CLEARED', signalId: active.signalId, context });
    expect(new EstComplaintSignalService(repository).getState()).toMatchObject({
      status: 'CLEARED',
      signalId: active.signalId,
      context,
    });
    expect(() => database.prepare('UPDATE est_complaint_signal_events SET message = ?').run('changed')).toThrow(
      'append-only',
    );
    database.close();
  });

  it('keeps adjudication and score changes outside the signal', () => {
    const database = createSqliteDb(':memory:');
    const service = new EstComplaintSignalService(new SqliteEstComplaintSignalRepository(database));

    const active = service.declare({ issue: 'TARGET_FAILURE', context: { ...context, lastShot: null } });

    expect(active).not.toHaveProperty('timeliness');
    expect(active).not.toHaveProperty('decision');
    expect(active).not.toHaveProperty('score');
    expect(active).not.toHaveProperty('timer');
    database.close();
  });

  it('stores each event with the context and last shot in their own columns', () => {
    const database = createSqliteDb(':memory:');
    const service = new EstComplaintSignalService(new SqliteEstComplaintSignalRepository(database));
    const active = service.declare({ issue: 'SHOT_VALUE', context, message: 'Displayed value looks wrong' });
    service.clear({ signalId: active.signalId, clearedBy: 'Lane user' });

    const columns = database
      .prepare('SELECT * FROM est_complaint_signal_events ORDER BY rowid')
      .all()
      .map((row) => {
        const { id, recorded_at, occurred_at, signal_id, signalled_at, ...rest } = row as Record<string, unknown>;
        expect(
          [id, recorded_at, occurred_at, signal_id, signalled_at].every((value) => typeof value === 'string'),
        ).toBe(true);
        return rest;
      });
    const stored = {
      issue: 'SHOT_VALUE',
      competition_id: context.competitionId,
      session_id: context.sessionId,
      participant_id: 'participant-12',
      participant_name: 'Test Athlete',
      start_number: '12',
      phase: 'MATCH',
      stage_index: 1,
      series_index: 2,
      series_shot_limit: 5,
      recorded_shots: 3,
      timed_target_program_id: 'rapid-4s',
      exposure_index: 2,
      last_shot_id: context.lastShot.shotId,
      last_shot_number_in_series: 3,
      last_shot_fired_at: '2026-09-04T00:00:00.000Z',
      last_shot_received_at: '2026-09-04T00:00:00.100Z',
      message: 'Displayed value looks wrong',
    };
    expect(columns).toEqual([
      { event_type: 'SIGNALLED', ...stored, cleared_by: null },
      { event_type: 'CLEARED', ...stored, cleared_by: 'Lane user' },
    ]);
    database.close();
  });

  it('rejects an inconsistent complaint context with the same checks as a malfunction declaration', () => {
    const database = createSqliteDb(':memory:');
    const service = new EstComplaintSignalService(new SqliteEstComplaintSignalRepository(database));

    expect(() => service.declare({ issue: 'OTHER', context: { ...context, recordedShots: 6 } })).toThrow(
      'recordedShots cannot exceed seriesShotLimit',
    );
    expect(() =>
      service.declare({ issue: 'OTHER', context: { ...context, timedTargetProgramId: null, exposureIndex: 1 } }),
    ).toThrow('An exposure index requires a timed-target program');
    expect(() => service.declare({ issue: 'OTHER', context: { ...context, seriesShotLimit: 0 } })).toThrow(
      'seriesShotLimit must be a positive integer',
    );
    database.close();
  });
});
