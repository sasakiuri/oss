// SPDX-License-Identifier: Apache-2.0
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createQualificationRecoveryRunStart } from '@/main/modules/qualification-recovery';
import { SqliteQualificationRecoveryRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryRepository';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

describe('SqliteQualificationRecoveryRepository', () => {
  let db: Database.Database;
  let repository: SqliteQualificationRecoveryRepository;

  beforeEach(() => {
    db = createSqliteDb(':memory:');
    repository = new SqliteQualificationRecoveryRepository(db);
  });

  afterEach(() => db.close());

  function appendStart(run = 1, startedAt = new Date('2026-09-03T00:59:00.000Z')) {
    repository.appendStarted(
      createQualificationRecoveryRunStart({
        runId: `run-${run}`,
        sequenceId: `sequence-${run}`,
        decisionId: `decision-${run}`,
        interruptionId: 'interruption-1',
        competitionId: 'competition-1',
        stageIndex: 1,
        seriesIndex: 2,
        expectedMatchProgramId: 'P25_MATCH_PRECISION_240',
        executionProgramId: 'P25_MATCH_PRECISION_240',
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
        targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
        loadAt: new Date('2026-09-03T01:00:00.000Z'),
        officialName: 'Jury Member',
        decisionRuleReference: '8.8.1(c-d)',
        decidedAt: new Date('2026-09-03T00:58:00.000Z'),
        startedAt,
      }),
    );
  }

  it('restores the latest active run after the clock moves behind a previous start', () => {
    appendStart();
    const cancelledAt = new Date('2026-09-03T00:59:10.000Z');
    repository.appendTerminal({
      runId: 'run-1',
      status: 'CANCELLED',
      reason: 'Official cancellation',
      occurredAt: cancelledAt,
      recordedAt: cancelledAt,
    });
    appendStart(2, new Date('2026-09-03T00:58:50.000Z'));

    const restored = new SqliteQualificationRecoveryRepository(db);
    expect(restored.findLatest()).toMatchObject({ runId: 'run-2', status: 'RUNNING' });
    expect(restored.findLatest('competition-1')).toMatchObject({ runId: 'run-2', status: 'RUNNING' });
    expect(restored.findByRunId('run-1')?.status).toBe('CANCELLED');
  });

  it('keeps recovery shots in acquisition order after a clock correction', () => {
    appendStart();
    for (const [index, recordedAt] of ['01:01:11', '01:01:10'].entries()) {
      repository.appendShot('run-1', {
        shotId: `shot-${index}`,
        observationId: `observation-${index}`,
        firedAt: new Date(`2026-09-03T01:01:0${index}.000Z`),
        recordedAt: new Date(`2026-09-03T${recordedAt}.000Z`),
      });
    }
    expect(repository.findByRunId('run-1')?.shots.map((shot) => shot.shotId)).toEqual(['shot-0', 'shot-1']);
  });

  it('projects start, shots and terminal state from an append-only event stream', () => {
    appendStart();
    repository.appendShot('run-1', {
      shotId: 'shot-1',
      observationId: 'observation-1',
      firedAt: new Date('2026-09-03T01:01:10.000Z'),
      recordedAt: new Date('2026-09-03T01:01:10.010Z'),
    });
    repository.appendTerminal({
      runId: 'run-1',
      status: 'COMPLETED',
      reason: 'All recovery recording windows elapsed',
      occurredAt: new Date('2026-09-03T01:02:43.000Z'),
      recordedAt: new Date('2026-09-03T01:02:43.010Z'),
    });

    expect(repository.findByRunId('run-1')).toMatchObject({
      decisionId: 'decision-1',
      status: 'COMPLETED',
      terminalReason: 'All recovery recording windows elapsed',
      shots: [{ shotId: 'shot-1', observationId: 'observation-1' }],
    });
  });

  it('deduplicates a replayed shot and terminal event without rewriting history', () => {
    appendStart();
    const shot = {
      shotId: 'shot-1',
      observationId: null,
      firedAt: new Date('2026-09-03T01:01:10.000Z'),
      recordedAt: new Date('2026-09-03T01:01:10.010Z'),
    };
    repository.appendShot('run-1', shot);
    repository.appendShot('run-1', shot);
    const terminal = {
      runId: 'run-1',
      status: 'CANCELLED' as const,
      reason: 'Official cancellation',
      occurredAt: new Date('2026-09-03T01:02:00.000Z'),
      recordedAt: new Date('2026-09-03T01:02:00.010Z'),
    };
    repository.appendTerminal(terminal);
    repository.appendTerminal(terminal);

    expect(repository.findByRunId('run-1')).toMatchObject({ status: 'CANCELLED', shots: [{ shotId: 'shot-1' }] });
    expect(
      (db.prepare('SELECT COUNT(*) AS count FROM qualification_recovery_run_events').get() as { count: number }).count,
    ).toBe(3);
  });

  it('prevents updates and deletes at the database boundary', () => {
    appendStart();
    expect(() => db.prepare("UPDATE qualification_recovery_run_events SET competition_id = 'changed'").run()).toThrow(
      'append-only',
    );
    expect(() => db.prepare('DELETE FROM qualification_recovery_run_events').run()).toThrow('append-only');
  });

  it('includes the Qualification recovery schema', () => {
    expect(Number(db.pragma('user_version', { simple: true }))).toBeGreaterThanOrEqual(16);
  });
});
