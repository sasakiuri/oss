// SPDX-License-Identifier: MIT
import { describe, expect, it } from 'vitest';

import { SqliteCompetitionShootOffShotOutbox } from '@/main/modules/competition-shoot-off/infra/SqliteCompetitionShootOffShotOutbox';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Score } from '@/main/modules/session/domain/Score';
import { Session } from '@/main/modules/session/domain/Session';
import { SqliteSessionRepository } from '@/main/modules/session/infra/SqliteSessionRepository';
import { LaneVistaShootOffSeriesReader } from '@/main/modules/vista/infra/LaneVistaShootOffSeriesReader';
import { createSqliteDb } from '@/main/shared-infra/sqlite/SqliteDb';

describe('Lane Vista shoot-off series', () => {
  it('reads published shoot-off membership without confusing competitions or sessions', async () => {
    const database = createSqliteDb(':memory:');
    try {
      const session = Session.create(Discipline.airRifle10m()).recordShot(null, new Score(109), new Date());
      await new SqliteSessionRepository(database).save(session);
      const competitionId = crypto.randomUUID();
      const shotId = session.allShots[0]!.id;
      const outbox = new SqliteCompetitionShootOffShotOutbox(database);
      const at = new Date().toISOString();
      outbox.enqueue({
        schemaVersion: 1,
        competitionId,
        runId: crypto.randomUUID(),
        iteration: 2,
        laneId: crypto.randomUUID(),
        shotId,
        x: null,
        y: null,
        effectiveScoreX10: 109,
        deviceScoreX10: 109,
        calculatedScoreX10: 109,
        innerTen: true,
        firedAt: at,
        receivedAt: at,
        publishedAt: at,
      });
      outbox.markPublished(shotId, new Date());
      const reader = new LaneVistaShootOffSeriesReader(database);
      expect([...reader.read(competitionId, session.id)]).toEqual([[shotId, 1]]);
      expect(reader.read(competitionId, 'other-session').size).toBe(0);
      expect(reader.read('other-competition', session.id).size).toBe(0);
    } finally {
      database.close();
    }
  });
});
