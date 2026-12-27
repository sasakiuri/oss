// SPDX-License-Identifier: Apache-2.0

import { describe, expect, it, vi } from 'vitest';

import { QualificationMalfunctionSignalService } from '@/main/modules/qualification-malfunction-signal';
import { SqliteQualificationMalfunctionSignalRepository } from '@/main/modules/qualification-malfunction-signal/infra/SqliteQualificationMalfunctionSignalRepository';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

const context = {
  competitionId: 'b2222222-2222-4222-a222-222222222222',
  sessionId: 'c3333333-3333-4333-a333-333333333333',
  participantId: 'd4444444-4444-4444-a444-444444444444',
  participantName: 'Test Athlete',
  startNumber: '12',
  phase: 'MATCH' as const,
  stageIndex: 1,
  seriesIndex: 2,
  seriesShotLimit: 5,
  recordedShots: 3,
  timedTargetProgramId: 'issf-pistol-25-rapid-8s',
  exposureIndex: 2,
};

describe('QualificationMalfunctionSignalService', () => {
  it('restores the latest declaration after the clock moves behind an earlier clearance', () => {
    const database = createSqliteDb(':memory:');
    const repository = new SqliteQualificationMalfunctionSignalRepository(database);
    const service = new QualificationMalfunctionSignalService(repository);
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      const first = service.declare({ context });
      service.clear({ signalId: first.signalId, clearedBy: 'Lane user' });
      vi.setSystemTime(Date.now() - 60_000);
      const latest = service.declare({ context, message: 'Second declaration' });

      expect(new QualificationMalfunctionSignalService(repository).getState()).toEqual(latest);
    } finally {
      vi.useRealTimers();
      database.close();
    }
  });

  it('persists an immutable declaration snapshot and its clearance', () => {
    const database = createSqliteDb(':memory:');
    const repository = new SqliteQualificationMalfunctionSignalRepository(database);
    const service = new QualificationMalfunctionSignalService(repository);

    const active = service.declare({ context, message: 'Possible failure to fire' });
    expect(active).toMatchObject({ status: 'ACTIVE', context, message: 'Possible failure to fire' });
    expect(Object.isFrozen(active.context)).toBe(true);
    expect(() => service.declare({ context })).toThrow('already active');

    const cleared = service.clear({ signalId: active.signalId, clearedBy: 'Lane user' });
    expect(cleared).toMatchObject({ status: 'CLEARED', signalId: active.signalId, context });
    expect(new QualificationMalfunctionSignalService(repository).getState()).toMatchObject({
      status: 'CLEARED',
      signalId: active.signalId,
      context,
    });
    expect(() =>
      database.prepare('UPDATE qualification_malfunction_signal_events SET message = ?').run('changed'),
    ).toThrow('append-only');
    database.close();
  });

  it('does not classify the declaration or own competition-control state', () => {
    const database = createSqliteDb(':memory:');
    const service = new QualificationMalfunctionSignalService(
      new SqliteQualificationMalfunctionSignalRepository(database),
    );

    const active = service.declare({ context: { ...context, phase: 'SIGHTING' } });

    expect(active).not.toHaveProperty('classification');
    expect(active).not.toHaveProperty('claimAssessment');
    expect(active).not.toHaveProperty('timer');
    database.close();
  });

  it('rejects inconsistent shot and timed-target context', () => {
    const database = createSqliteDb(':memory:');
    const service = new QualificationMalfunctionSignalService(
      new SqliteQualificationMalfunctionSignalRepository(database),
    );

    expect(() => service.declare({ context: { ...context, recordedShots: 6 } })).toThrow(
      'recordedShots cannot exceed seriesShotLimit',
    );
    expect(() => service.declare({ context: { ...context, timedTargetProgramId: null, exposureIndex: 1 } })).toThrow(
      'requires a timed-target program',
    );
    database.close();
  });

  it('stores each event with the context in its own columns', () => {
    const database = createSqliteDb(':memory:');
    const service = new QualificationMalfunctionSignalService(
      new SqliteQualificationMalfunctionSignalRepository(database),
    );
    const active = service.declare({ context, message: 'Possible failure to fire' });
    service.clear({ signalId: active.signalId, clearedBy: 'Lane user' });

    const columns = database
      .prepare('SELECT * FROM qualification_malfunction_signal_events ORDER BY rowid')
      .all()
      .map((row) => {
        const { id, recorded_at, occurred_at, signal_id, signalled_at, ...rest } = row as Record<string, unknown>;
        expect(
          [id, recorded_at, occurred_at, signal_id, signalled_at].every((value) => typeof value === 'string'),
        ).toBe(true);
        return rest;
      });
    const stored = {
      competition_id: context.competitionId,
      session_id: context.sessionId,
      participant_id: context.participantId,
      participant_name: 'Test Athlete',
      start_number: '12',
      phase: 'MATCH',
      stage_index: 1,
      series_index: 2,
      series_shot_limit: 5,
      recorded_shots: 3,
      timed_target_program_id: 'issf-pistol-25-rapid-8s',
      exposure_index: 2,
      message: 'Possible failure to fire',
    };
    expect(columns).toEqual([
      { event_type: 'SIGNALLED', ...stored, cleared_by: null },
      { event_type: 'CLEARED', ...stored, cleared_by: 'Lane user' },
    ]);
    database.close();
  });
});
