import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { CompetitionShotObservation } from '@/main/modules/mqtt/domain/ICompetitionShotJournal';
import { SqliteCompetitionShotJournal } from '@/main/modules/mqtt/infra/SqliteCompetitionShotJournal';

import { migratedDatabase } from '../../../../../helpers/database';

describe('SqliteCompetitionShotJournal', () => {
  let database: Database.Database;
  let journal: SqliteCompetitionShotJournal;

  beforeEach(() => {
    database = migratedDatabase();
    journal = new SqliteCompetitionShotJournal(database);
  });

  afterEach(() => database.close());

  const base: CompetitionShotObservation = {
    id: '11111111-1111-4111-8111-111111111111',
    competitionId: 'competition-1',
    laneId: 'lane-1',
    sessionId: 'session-1',
    shotId: 'shot-1',
    sourceObservationId: 'observation-1',
    x: 0.25,
    y: -0.5,
    legacyRawScoreX10: 101,
    deviceScoreX10: 99,
    calculatedScoreX10: 103,
    calculatedScoreAvailable: true,
    effectiveScoreX10: 101,
    targetProfileId: 'ISSF_PISTOL_25M_PRECISION_2026',
    scoringGaugeProfileId: 'ISSF_CENTER_FIRE_9_65_2026',
    innerTen: false,
    mode: 'MATCH',
    firedAt: new Date('2026-08-28T00:00:00.000Z'),
    receivedAt: new Date('2026-08-28T00:00:00.020Z'),
    stageIndex: 1,
    scored: true,
    seriesIndex: 2,
    shotNumberInSeries: 3,
    isRecorded: true,
    isReplay: false,
    publishedAt: new Date('2026-08-28T00:00:00.030Z'),
    observedAt: new Date('2026-08-28T00:00:00.040Z'),
    payloadJson: '{"delivery":1}',
  };

  it('preserves separate score evidence and repeated MQTT deliveries', () => {
    journal.append(base);
    journal.append({
      ...base,
      id: '22222222-2222-4222-8222-222222222222',
      isReplay: true,
      observedAt: new Date('2026-08-28T00:01:00.000Z'),
      payloadJson: '{"delivery":2}',
    });

    const restored = journal.findByCompetition('competition-1');
    expect(restored).toHaveLength(2);
    expect(restored[0]).toEqual(base);
    expect(restored[1]).toMatchObject({ shotId: 'shot-1', isReplay: true, payloadJson: '{"delivery":2}' });
  });

  it('reads display fields in journal order, including replays and ties in observation time', () => {
    journal.append({ ...base, id: 'second', isReplay: true, innerTen: true, effectiveScoreX10: 105 });
    journal.append(base);
    journal.append({ ...base, id: 'earlier', observedAt: base.firedAt, isRecorded: false, deviceScoreX10: null });
    journal.append({ ...base, id: 'other', competitionId: 'other' });

    const displayed = journal.findForDisplay(base.competitionId);
    expect(displayed.map((shot) => [shot.effectiveScoreX10, shot.innerTen, shot.isRecorded])).toEqual([
      [101, false, false],
      [101, false, true],
      [105, true, true],
    ]);
    const full = journal.findByCompetition(base.competitionId);
    expect(full).toMatchObject(displayed);
    expect(displayed[1]).toMatchObject({ firedAt: base.firedAt, publishedAt: base.publishedAt, scored: true });
    expect(displayed[0]).not.toHaveProperty('payloadJson');
    expect(full[0]?.payloadJson).toBe(base.payloadJson);
  });

  it('reads the current transaction on every lookup, including after rollback', () => {
    expect(journal.findByCompetition(base.competitionId)).toEqual([]);
    expect(journal.findForDisplay(base.competitionId)).toEqual([]);
    database.exec('BEGIN');
    journal.append(base);
    expect(journal.findByCompetition(base.competitionId)).toEqual([base]);
    expect(journal.findForDisplay(base.competitionId)).toHaveLength(1);
    database.exec('ROLLBACK');
    expect(journal.findByCompetition(base.competitionId)).toEqual([]);
    expect(journal.findForDisplay(base.competitionId)).toEqual([]);

    const replacement = { ...base, competitionId: 'competition-2', payloadJson: '{"delivery":2}' };
    journal.append(replacement);
    expect(journal.findByCompetition(replacement.competitionId)).toEqual([replacement]);
    expect(journal.findByCompetition(base.competitionId)).toEqual([]);
  });
});
