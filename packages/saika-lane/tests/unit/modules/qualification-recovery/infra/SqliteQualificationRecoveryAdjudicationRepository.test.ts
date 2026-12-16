// SPDX-License-Identifier: MIT
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  createQualificationRecoveryAdjudication,
  type QualificationRecoveryAdjudicationShot,
} from '@/main/modules/qualification-recovery';
import { SqliteQualificationRecoveryAdjudicationRepository } from '@/main/modules/qualification-recovery/infra/SqliteQualificationRecoveryAdjudicationRepository';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { Session } from '@/main/modules/session/domain/Session';
import { Shot } from '@/main/modules/session/domain/Shot';
import { SqliteSessionRepository } from '@/main/modules/session/infra/SqliteSessionRepository';
import { SqliteShotTable } from '@/main/modules/session/infra/SqliteShotTable';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

import {
  shotWithEveryField,
  shotWithoutOptionalFields,
  shotWithZeroDeviceScore,
} from '../../../../helpers/storedShots';

describe('SqliteQualificationRecoveryAdjudicationRepository', () => {
  let db: Database.Database;
  let sessionRepository: SqliteSessionRepository;
  let repository: SqliteQualificationRecoveryAdjudicationRepository;

  beforeEach(() => {
    db = createSqliteDb(':memory:');
    sessionRepository = new SqliteSessionRepository(db);
    repository = new SqliteQualificationRecoveryAdjudicationRepository(db, new SqliteShotTable(db));
  });

  afterEach(() => db.close());

  it('keeps annulled evidence while projecting only the repeated series into Session score', async () => {
    let session = Session.create(Discipline.pistol25m(), 'RING');
    session = session.recordShot(
      new ImpactPoint(1, 1),
      new Score(90),
      new Date('2026-09-03T01:00:01Z'),
      undefined,
      false,
      Mode.match(),
    );
    session = session.recordShot(
      new ImpactPoint(2, 1),
      new Score(80),
      new Date('2026-09-03T01:00:02Z'),
      undefined,
      false,
      Mode.match(),
    );
    await sessionRepository.save(session);

    const repeated = Array.from({ length: 5 }, (_, index) => creditedShot(index + 1, 95 - index * 10));
    const adjudication = repository.append(
      createQualificationRecoveryAdjudication({
        id: 'adjudication-1',
        runId: 'run-1',
        competitionId: 'competition-1',
        sessionId: session.id,
        decisionId: 'decision-1',
        interruptionId: 'interruption-1',
        treatment: 'ANNUL_AND_REPEAT',
        stageIndex: 1,
        seriesIndex: 0,
        sessionSeriesNumber: 1,
        expectedRecordedShots: 2,
        authorizedShots: 5,
        decisionOfficialName: 'Jury Member A',
        decisionRuleReference: '8.8.1(b)',
        decidedAt: new Date('2026-09-03T01:01:00Z'),
        appliedBy: 'Range Officer B',
        statement: 'Repeated series checked and credited.',
        appliedAt: new Date('2026-09-03T01:03:00Z'),
        shots: [
          ...session.matchShots.map((shot) => ({ disposition: 'ANNULLED_ORIGINAL' as const, shot })),
          ...repeated.map((shot, index) => ({
            disposition: index === 4 ? ('CREDITED_MISS' as const) : ('CREDITED_RECOVERY' as const),
            shot,
          })),
        ],
      }),
    );

    expect(adjudication.shots).toHaveLength(7);
    const projected = await sessionRepository.findById(session.id);
    expect(projected?.matchShots.map((shot) => shot.score.value)).toEqual([95, 85, 75, 65, 55]);
    expect(projected?.matchShots.map((shot) => shot.shotNumber)).toEqual([1, 2, 3, 4, 5]);
    expect(db.prepare('SELECT COUNT(*) AS count FROM shots WHERE sessionId = ?').get(session.id)).toEqual({ count: 7 });

    await sessionRepository.save(projected!);
    expect(db.prepare('SELECT COUNT(*) AS count FROM shots WHERE sessionId = ?').get(session.id)).toEqual({ count: 7 });
    expect(repository.findByRunId('run-1')).toMatchObject({
      treatment: 'ANNUL_AND_REPEAT',
      appliedBy: 'Range Officer B',
    });
  });

  it('makes the adjudication and its shot evidence immutable', async () => {
    let session = Session.create(Discipline.pistol25m(), 'RING');
    session = session.recordShot(null, Score.miss(), new Date('2026-09-03T01:00:01Z'), undefined, false, Mode.match());
    await sessionRepository.save(session);
    repository.append(
      createQualificationRecoveryAdjudication({
        id: 'adjudication-2',
        runId: 'run-2',
        competitionId: 'competition-2',
        sessionId: session.id,
        decisionId: 'decision-2',
        interruptionId: 'interruption-2',
        treatment: 'COMPLETE_REMAINING_SHOTS',
        stageIndex: 1,
        seriesIndex: 0,
        sessionSeriesNumber: 1,
        expectedRecordedShots: 1,
        authorizedShots: 1,
        decisionOfficialName: 'Jury Member A',
        decisionRuleReference: '8.8.1(c-d)',
        decidedAt: new Date('2026-09-03T01:01:00Z'),
        appliedBy: 'Range Officer B',
        statement: 'Completion shot credited.',
        appliedAt: new Date('2026-09-03T01:03:00Z'),
        shots: [
          { disposition: 'PRESERVED_ORIGINAL', shot: session.matchShots[0]! },
          { disposition: 'CREDITED_RECOVERY', shot: creditedShot(2, 90) },
        ],
      }),
    );

    expect(() => db.prepare("UPDATE qualification_recovery_adjudications SET applied_by = 'Changed'").run()).toThrow(
      'immutable',
    );
    expect(() => db.prepare('DELETE FROM qualification_recovery_adjudication_shots').run()).toThrow('append-only');
  });

  describe('stored shot formats', () => {
    const adjudicationOf = (sessionId: string, shots: QualificationRecoveryAdjudicationShot[], runId = 'run-format') =>
      createQualificationRecoveryAdjudication({
        id: `adjudication-${runId}`,
        runId,
        competitionId: 'competition-1',
        sessionId,
        decisionId: 'decision-1',
        interruptionId: 'interruption-1',
        treatment: shots.some((entry) => entry.disposition === 'ANNULLED_ORIGINAL')
          ? 'ANNUL_AND_REPEAT'
          : 'COMPLETE_REMAINING_SHOTS',
        stageIndex: 1,
        seriesIndex: 0,
        sessionSeriesNumber: 2,
        expectedRecordedShots: shots.filter((entry) => entry.disposition.endsWith('_ORIGINAL')).length,
        authorizedShots: shots.filter((entry) => entry.disposition.startsWith('CREDITED_')).length,
        decisionOfficialName: 'Jury Member A',
        decisionRuleReference: '8.8.1(c-d)',
        decidedAt: new Date('2026-12-17T01:01:00Z'),
        appliedBy: 'Range Officer B',
        statement: 'Completion shots credited.',
        appliedAt: new Date('2026-12-17T01:03:00Z'),
        shots,
      });
    const recordedOriginal = async () => {
      const session = Session.create(Discipline.airRifle10m()).recordShot(
        new ImpactPoint(0.5, 0.5),
        new Score(100),
        new Date('2026-12-17T01:00:00Z'),
        undefined,
        false,
        Mode.match(),
      );
      await sessionRepository.save(session);
      return { session, original: session.matchShots[0]! };
    };

    it('inserts credited shots as session rows and keeps each shot snapshot in its pinned JSON', async () => {
      const { session, original } = await recordedOriginal();
      const adjudication = repository.append(
        adjudicationOf(session.id, [
          { disposition: 'PRESERVED_ORIGINAL', shot: original },
          { disposition: 'CREDITED_RECOVERY', shot: shotWithEveryField() },
          { disposition: 'CREDITED_MISS', shot: shotWithoutOptionalFields() },
          { disposition: 'CREDITED_RECOVERY', shot: shotWithZeroDeviceScore() },
        ]),
      );

      expect(db.prepare('SELECT * FROM shots WHERE id LIKE ? ORDER BY shotNumber').all('aaaaaaaa-%')).toEqual([
        {
          id: 'aaaaaaaa-0000-4000-8000-000000000001',
          sessionId: session.id,
          shotNumber: 1,
          seriesNumber: 0,
          impactPointX: 1.25,
          impactPointY: -0.5,
          score: 104,
          innerTen: 1,
          timestamp: '2026-12-17T01:00:01.000Z',
          mode: 'SIGHTING',
          deviceScore: 103,
          calculatedScore: 105,
          receivedAt: '2026-12-17T01:00:01.020Z',
          observationId: 'bbbbbbbb-0000-4000-8000-000000000001',
          targetProfileId: 'ISSF_AIR_RIFLE_10M_2026',
          scoringGaugeProfileId: 'ISSF_SMALLBORE_5_60_2026',
          competitionContext:
            '{"competitionId":"competition-1","stageIndex":0,"seriesIndex":2,"athleteModeObserved":true}',
        },
        {
          id: 'aaaaaaaa-0000-4000-8000-000000000002',
          sessionId: session.id,
          shotNumber: 2,
          seriesNumber: 1,
          impactPointX: null,
          impactPointY: null,
          score: 0,
          innerTen: 0,
          timestamp: '2026-12-17T01:00:02.000Z',
          mode: 'MATCH',
          deviceScore: null,
          calculatedScore: 0,
          receivedAt: '2026-12-17T01:00:02.000Z',
          observationId: null,
          targetProfileId: null,
          scoringGaugeProfileId: null,
          competitionContext: null,
        },
        {
          id: 'aaaaaaaa-0000-4000-8000-000000000003',
          sessionId: session.id,
          shotNumber: 3,
          seriesNumber: 1,
          impactPointX: 0,
          impactPointY: 0,
          score: 98,
          innerTen: 0,
          timestamp: '2026-12-17T01:00:03.000Z',
          mode: 'MATCH',
          deviceScore: 0,
          calculatedScore: 98,
          receivedAt: '2026-12-17T01:00:03.000Z',
          observationId: null,
          targetProfileId: null,
          scoringGaugeProfileId: null,
          competitionContext: '{"competitionId":"competition-1","stageIndex":1,"seriesIndex":0}',
        },
      ]);
      expect(db.prepare('SELECT seriesNumber FROM shots WHERE id = ?').get(original.id)).toEqual({ seriesNumber: 2 });
      expect(
        (
          db
            .prepare(
              'SELECT shot_snapshot_json FROM qualification_recovery_adjudication_shots WHERE shot_id LIKE ? ORDER BY rowid',
            )
            .all('aaaaaaaa-%') as { shot_snapshot_json: string }[]
        ).map((row) => row.shot_snapshot_json),
      ).toEqual([
        '{"id":"aaaaaaaa-0000-4000-8000-000000000001","impactPoint":{"x":1.25,"y":-0.5},"score":104,"mode":"SIGHTING","timestamp":"2026-12-17T01:00:01.000Z","shotNumber":1,"seriesNumber":0,"innerTen":true,"deviceScore":103,"calculatedScore":105,"receivedAt":"2026-12-17T01:00:01.020Z","sourceObservationId":"bbbbbbbb-0000-4000-8000-000000000001","targetProfileId":"ISSF_AIR_RIFLE_10M_2026","scoringGaugeProfileId":"ISSF_SMALLBORE_5_60_2026","competitionContext":{"competitionId":"competition-1","stageIndex":0,"seriesIndex":2,"athleteModeObserved":true}}',
        '{"id":"aaaaaaaa-0000-4000-8000-000000000002","impactPoint":null,"score":0,"mode":"MATCH","timestamp":"2026-12-17T01:00:02.000Z","shotNumber":2,"seriesNumber":1,"innerTen":false,"deviceScore":null,"calculatedScore":0,"receivedAt":"2026-12-17T01:00:02.000Z","sourceObservationId":null,"targetProfileId":null,"scoringGaugeProfileId":null}',
        '{"id":"aaaaaaaa-0000-4000-8000-000000000003","impactPoint":{"x":0,"y":0},"score":98,"mode":"MATCH","timestamp":"2026-12-17T01:00:03.000Z","shotNumber":3,"seriesNumber":1,"innerTen":false,"deviceScore":0,"calculatedScore":98,"receivedAt":"2026-12-17T01:00:03.000Z","sourceObservationId":null,"targetProfileId":null,"scoringGaugeProfileId":null,"competitionContext":{"competitionId":"competition-1","stageIndex":1,"seriesIndex":0}}',
      ]);
      expect(adjudication.shots.map((entry) => entry.shot)).toEqual([
        original,
        shotWithEveryField(),
        shotWithoutOptionalFields(),
        shotWithZeroDeviceScore(),
      ]);
    });

    it('refuses a credited shot whose id is already stored and leaves no part of the adjudication', async () => {
      const { session, original } = await recordedOriginal();
      const duplicate = Shot.reconstruct({ ...shotWithoutOptionalFields(), id: original.id });

      expect(() =>
        repository.append(adjudicationOf(session.id, [{ disposition: 'CREDITED_RECOVERY', shot: duplicate }])),
      ).toThrow(/UNIQUE constraint failed: shots.id/);
      expect(repository.findByRunId('run-format')).toBeNull();
      expect(db.prepare('SELECT seriesNumber, score FROM shots').all()).toEqual([{ seriesNumber: 1, score: 100 }]);
    });

    it('refuses an original that is not stored in the session', async () => {
      const { session, original } = await recordedOriginal();
      for (const disposition of ['PRESERVED_ORIGINAL', 'ANNULLED_ORIGINAL'] as const) {
        expect(() =>
          repository.append(
            adjudicationOf(
              'another-session',
              [
                { disposition, shot: original },
                { disposition: 'CREDITED_RECOVERY', shot: shotWithEveryField() },
              ],
              `run-${disposition}`,
            ),
          ),
        ).toThrow(`Original shot ${original.id} is unavailable for adjudication`);
      }
      expect(repository.findByRunId('run-PRESERVED_ORIGINAL')).toBeNull();
      expect(repository.findByRunId('run-ANNULLED_ORIGINAL')).toBeNull();
      expect((await sessionRepository.findById(session.id))!.allShots).toEqual(session.allShots);
    });
  });
});

function creditedShot(shotNumber: number, score: number): Shot {
  return Shot.reconstruct({
    id: `00000000-0000-4000-8000-${String(shotNumber).padStart(12, '0')}`,
    impactPoint: score > 0 ? new ImpactPoint(1, -1) : null,
    score: new Score(score),
    mode: Mode.match(),
    timestamp: new Date(`2026-09-03T01:02:0${shotNumber}Z`),
    shotNumber,
    seriesNumber: 1,
    innerTen: false,
    calculatedScore: new Score(score),
    receivedAt: new Date(`2026-09-03T01:02:0${shotNumber}.010Z`),
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
    scoringGaugeProfileId: 'ISSF_SMALLBORE_5_60_2026',
  });
}
