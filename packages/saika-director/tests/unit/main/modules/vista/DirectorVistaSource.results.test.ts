// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { SqliteScoringDecisionRepository } from '@/main/modules/scoring-decisions/infra/SqliteScoringDecisionRepository';
import { ScoringDecision } from '@/main/modules/scoring-decisions/domain/ScoringDecision';
import { DirectorVistaSource } from '@/main/modules/vista/application/DirectorVistaSource';
import { SqliteVistaSourceStore } from '@/main/modules/vista/infra/SqliteVistaSourceStore';
import { seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';

import {
  useDirectorVistaFixture,
  championshipId,
  competitionId,
  control,
  eventId,
  fire,
  identity,
  laneId,
  participantId,
  publishedAt,
  shot,
  vistaOperationSources,
} from '../../../../helpers/vista/directorVistaFixture';

// Director Vista source: published results and corrections.
describe('Director Vista source', () => {
  const vista = useDirectorVistaFixture();

  it.each(['RPO', 'MQS', 'OOC', 'DNS', 'DNF', 'DSQ', 'DQB'] as const)(
    'applies the %s public score and rank policy in both saved event and relay views',
    async (entryStatus) => {
      const hidesScore = ['DNS', 'DSQ', 'DQB'].includes(entryStatus);
      vista.officialSource('BP60', 2);
      const before = await vista.source.snapshot(`${competitionId}:event`);
      vista.db.prepare('UPDATE participants SET entry_status = ? WHERE id = ?').run(entryStatus, participantId);
      for (const scope of ['event', 'relay']) {
        const result = await vista.source.snapshot(`${competitionId}:${scope}`);
        expect(result.ranking!.rows.find((row) => row.id === participantId)).toMatchObject({
          rank: null,
          classification: entryStatus,
          total: ['DNS', 'DSQ', 'DQB'].includes(entryStatus) ? null : 600,
        });
        expect(result.ranking!.rows.filter((row) => row.rank !== null).map((row) => row.rank)).toEqual([1]);
        const participant = result.participants.find((row) => row.id === participantId)!;
        expect(participant.total).toBe(['DNS', 'DSQ', 'DQB'].includes(entryStatus) ? null : 600);
        expect(participant.series.every((series) => series.total === null)).toBe(hidesScore);
        expect(participant.shots.length).toBeGreaterThan(0);
      }
      expect((await vista.source.snapshot(`${competitionId}:event`)).revision).not.toBe(before.revision);
      const stored = vista.db
        .prepare('SELECT source_json, snapshot_json FROM vista_competition_sources WHERE id = ?')
        .get(competitionId) as { source_json: string; snapshot_json: string };
      expect(vista.db.prepare('SELECT total_score FROM results WHERE participant_id = ?').get(participantId)).toEqual({
        total_score: 600,
      });
      const archivedSource = { ...JSON.parse(stored.source_json), frozenShotIds: [] };
      vista.db
        .prepare('UPDATE vista_competition_sources SET source_json = ? WHERE id = ?')
        .run(JSON.stringify(archivedSource), competitionId);
      const archived = await vista.source.snapshot(`${competitionId}:relay`);
      const participant = archived.participants.find((row) => row.id === participantId)!;
      expect(participant.total).toBe(hidesScore ? null : 600);
      expect(participant.series.every((series) => series.total === null)).toBe(hidesScore);
      expect(participant.shots.length).toBeGreaterThan(0);
      expect(archived.ranking!.rows.find((row) => row.id === participantId)!.total).toBe(hidesScore ? null : 600);
    },
  );

  it.each(['live', 'archive'] as const)(
    'revises legacy %s public scores without changing the selected generation',
    async (kind) => {
      vista.officialSource('BP60', 2);
      vista.db.prepare('UPDATE participants SET entry_status = ? WHERE id = ?').run('DSQ', participantId);
      const before = await vista.source.snapshot(`${competitionId}:relay`);
      const stored = vista.db
        .prepare('SELECT source_json, snapshot_json FROM vista_competition_sources WHERE id = ?')
        .get(competitionId) as { source_json: string; snapshot_json: string };
      const legacy = JSON.parse(stored.snapshot_json);
      const participant = legacy.participants.find((row: { id: string }) => row.id === participantId);
      participant.total = 600;
      participant.series.forEach((series: { total: number }) => {
        series.total = 100;
      });
      for (const ranking of [legacy.ranking, legacy.eventRanking])
        ranking.rows.find((row: { id: string }) => row.id === participantId).total = 600;
      const savedSource = JSON.parse(stored.source_json);
      if (kind === 'archive') savedSource.frozenShotIds = [];
      vista.db
        .prepare('UPDATE vista_competition_sources SET source_json = ?, snapshot_json = ? WHERE id = ?')
        .run(JSON.stringify(savedSource), JSON.stringify(legacy), competitionId);
      const corrected = await vista.source.snapshot(`${competitionId}:relay`);
      expect(corrected.generation).toBe(before.generation);
      expect(corrected.revision).toBeGreaterThan(before.revision);
      expect(corrected.participants.find((row) => row.id === participantId)!.total).toBeNull();
      expect(corrected.ranking!.rows.find((row) => row.id === participantId)!.total).toBeNull();
      expect((await vista.source.snapshot(`${competitionId}:relay`)).revision).toBe(corrected.revision);
      expect(vista.db.prepare('SELECT total_score FROM results WHERE participant_id = ?').get(participantId)).toEqual({
        total_score: 600,
      });
      if (kind === 'live') {
        vista.db.prepare('UPDATE participants SET entry_status = ? WHERE id = ?').run('COMPETING', participantId);
      }
      const restored = await vista.source.snapshot(`${competitionId}:relay`);
      expect(restored.participants.find((row) => row.id === participantId)!.total).toBe(kind === 'live' ? 600 : null);
      expect(restored.generation).toBe(before.generation);
      expect(restored.revision).toBeGreaterThanOrEqual(corrected.revision);
      expect(restored.revision > corrected.revision).toBe(kind === 'live');
    },
  );

  it.each(
    (['BP60', 'BR60S_FINAL'] as const).flatMap((eventCode) =>
      (['DSQ', 'DQB', 'AD_DSQ'] as const).map((classificationCode) => ({ eventCode, classificationCode })),
    ),
  )(
    'excludes $classificationCode from $eventCode relay places until revoked',
    async ({ eventCode, classificationCode }) => {
      const fixture = vista.officialSource(eventCode, 2);
      const originalRelay = await vista.source.snapshot(`${competitionId}:relay`);
      const originalEvent = await vista.source.snapshot(`${competitionId}:event`);
      const target = {
        eventId,
        participantId,
        relayNumber: 1,
        resultScope: eventCode === 'BR60S_FINAL' ? ('FINAL' as const) : ('QUALIFICATION' as const),
        resultIdAtDecision: fixture.ids[0]!,
        sourceCompetitionId: competitionId,
      };
      const decisions = new SqliteScoringDecisionRepository(vista.db);
      const decision = ScoringDecision.create({
        ...target,
        type: 'DISQUALIFICATION',
        applicationPolicy: 'NONE',
        classificationCode,
        ruleReference: 'Jury classification decision',
        publicRemark: 'Athlete disqualified',
        officialName: 'Jury',
        decidedAt: new Date(publishedAt),
      });
      decisions.append(decision);
      const official = (await fixture.reader.getByEvent(eventId)).find((row) => row.participantId === participantId)!;
      expect(official).toMatchObject({ rank: 0, classificationCode, totalScore: 0 });
      const classifiedRelay = await vista.source.snapshot(`${competitionId}:relay`);
      const classifiedEvent = await vista.source.snapshot(`${competitionId}:event`);
      for (const snapshot of [classifiedRelay, classifiedEvent]) {
        expect(snapshot.ranking!.rows.find((row) => row.id === participantId)).toMatchObject({
          rank: null,
          classification: classificationCode,
          total: null,
        });
        expect(snapshot.participants.find((participant) => participant.id === participantId)!.status).toBe(
          classificationCode,
        );
      }
      expect(classifiedRelay.revision).toBeGreaterThan(originalRelay.revision);

      decisions.append(
        ScoringDecision.createRevocation({
          ...target,
          reversesDecisionId: decision.id,
          ruleReference: 'Jury classification decision withdrawn',
          reason: 'Classification withdrawn after review',
          officialName: 'Jury',
          decidedAt: new Date(Date.parse(publishedAt) + 1000),
        }),
      );
      const restoredRelay = await vista.source.snapshot(`${competitionId}:relay`);
      const restoredEvent = await vista.source.snapshot(`${competitionId}:event`);
      expect(restoredRelay.ranking!.rows).toEqual(originalRelay.ranking!.rows);
      expect(restoredEvent.ranking!.rows).toEqual(originalEvent.ranking!.rows);
      expect(restoredRelay.participants).toEqual(originalRelay.participants);
      expect(restoredRelay.revision).toBeGreaterThan(classifiedRelay.revision);
    },
  );

  it('orders finished Final relay rows by the official placements after a tie is resolved', async () => {
    const fixture = vista.officialSource('BR60S_FINAL', 2);
    vista.db.prepare('UPDATE final_results SET final_rank = ? WHERE id = ?').run(2, fixture.ids[0]!);
    vista.db.prepare('UPDATE final_results SET final_rank = ? WHERE id = ?').run(1, fixture.ids[1]!);

    const relay = await vista.source.snapshot(`${competitionId}:relay`);
    const event = await vista.source.snapshot(`${competitionId}:event`);

    expect(relay.ranking!.rows.map((row) => row.rank)).toEqual([1, 2]);
    expect(relay.ranking!.rows.map((row) => row.id)).toEqual(event.ranking!.rows.map((row) => row.id));
    expect(relay.ranking!.rows[0]!.id).toBe(relay.participants[1]!.id);
  });

  it.each([
    ['BP60', 1],
    ['BP60', 2],
    ['BR60S_FINAL', 1],
    ['BR60S_FINAL', 2],
  ] as const)('retains corrected %s results when one of %i participants is deleted', async (eventCode, count) => {
    const fixture = vista.officialSource(eventCode, count);
    fixture.apply([
      {
        operation: 'REPLACE',
        shotIndex: 0,
        scoreX10: 90,
        decimalScore: 9,
        innerTen: false,
        sourceShotId: fixture.observations[0]![0]!.shotId,
        evidenceReference: 'Jury score correction',
      },
    ]);
    const corrected = await vista.source.snapshot(`${competitionId}:relay`);
    const event = await vista.source.snapshot(`${competitionId}:event`);
    expect(corrected.participants[0]!.total).toBe(eventCode === 'BP60' ? 599 : 239);

    vista.db.prepare('DELETE FROM participants WHERE id = ?').run(participantId);
    await expect(fixture.reader.getByEvent(eventId)).resolves.toHaveLength(count - 1);

    const retained = await vista.source.snapshot(`${competitionId}:relay`);
    expect(retained.participants).toEqual(
      corrected.participants.map((participant) => ({ ...participant, dataState: 'stale', clock: null })),
    );
    expect(retained.ranking).toEqual({ ...corrected.ranking, state: 'UNVERIFIED' });
    expect((await vista.source.snapshot(`${competitionId}:event`)).ranking).toEqual({
      ...event.ranking,
      state: 'UNVERIFIED',
    });
    expect(retained.revision).toBeGreaterThan(corrected.revision);

    vista.source = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaOperationSources(vista.db),
      vista.registry,
      vista.journal,
      { getSnapshot: vista.board },
      identity,
      () => vista.checkedAt,
      async () => [],
    );
    expect(await vista.source.snapshot(`${competitionId}:relay`)).toEqual(retained);
  });

  it('uses and withdraws Jury inner-ten corrections for relay places through the official reader', async () => {
    const fixture = vista.officialSource('BP60', 2);
    const before = await vista.source.snapshot(`${competitionId}:relay`);
    expect(before.ranking!.rows.map((row) => row.id)).toEqual([before.participants[1]!.id, participantId]);
    const application = fixture.apply(
      fixture.observations[0]!.slice(0, 2).map((entry, shotIndex) => ({
        operation: 'REPLACE',
        shotIndex,
        scoreX10: 100,
        decimalScore: 10.4,
        innerTen: true,
        sourceShotId: entry.shotId,
        evidenceReference: 'Independent inner-ten evidence',
      })),
    );
    const corrected = await vista.source.snapshot(`${competitionId}:relay`);
    expect(corrected.ranking!.rows.map((row) => ({ id: row.id, rank: row.rank }))).toEqual([
      { id: participantId, rank: 1 },
      { id: before.participants[1]!.id, rank: 2 },
    ]);
    expect((await vista.source.snapshot(`${competitionId}:event`)).ranking!.rows.map((row) => row.id)).toEqual(
      corrected.ranking!.rows.map((row) => row.id),
    );
    expect(corrected.generation).toBe(before.generation);
    expect(corrected.revision).toBeGreaterThan(before.revision);
    fixture.withdraw(application.id);
    const tiedApplication = fixture.apply(
      fixture.observations[0]!.slice(0, 2).map((entry, shotIndex) => ({
        operation: 'REPLACE',
        shotIndex,
        scoreX10: 100,
        decimalScore: 10.4,
        innerTen: shotIndex === 0,
        sourceShotId: entry.shotId,
        evidenceReference: 'Revised inner-ten evidence',
      })),
    );
    const tied = await vista.source.snapshot(`${competitionId}:relay`);
    expect(tied.ranking!.rows.map((row) => row.id)).toEqual(corrected.ranking!.rows.map((row) => row.id));
    expect(tied.ranking!.rows.map((row) => row.rank)).toEqual([1, 1]);
    expect(tied.participants).toEqual(corrected.participants);
    expect(tied.ranking!.revision).not.toBe(corrected.ranking!.revision);
    fixture.withdraw(tiedApplication.id);
    const restored = await vista.source.snapshot(`${competitionId}:relay`);
    expect(restored.ranking!.rows).toEqual(before.ranking!.rows);
    expect(restored.participants[0]!.shots).toEqual(before.participants[0]!.shots);
    expect(restored.revision).toBeGreaterThan(corrected.revision);
  });

  it.each(['BP60', 'BR60S_FINAL'])(
    'preserves original %s shot identity across insertions and unknown replacements',
    async (eventCode) => {
      const fixture = vista.officialSource(eventCode);
      const before = await vista.source.snapshot(`${competitionId}:relay`);
      const originals = before.participants[0]!.shots;
      expect(originals[0]).toMatchObject({
        id: fixture.observations[0]![0]!.shotId,
        score: 10,
        x: 1.5,
        y: -2,
        recorded: true,
      });
      const application = fixture.apply([
        {
          operation: 'INSERT_MISSING',
          shotIndex: 0,
          scoreX10: 90,
          decimalScore: null,
          innerTen: false,
          sourceShotId: null,
          evidenceReference: 'Missing first shot',
        },
        {
          operation: 'INSERT_MISSING',
          shotIndex: 2,
          scoreX10: 80,
          decimalScore: null,
          innerTen: false,
          sourceShotId: null,
          evidenceReference: 'Missing second shot',
        },
        {
          operation: 'REPLACE',
          shotIndex: 3,
          scoreX10: 70,
          decimalScore: null,
          innerTen: false,
          sourceShotId: null,
          evidenceReference: 'Unknown replacement identity',
        },
      ]);
      const corrected = await vista.source.snapshot(`${competitionId}:relay`);
      const shots = corrected.participants[0]!.shots;
      expect(shots.slice(0, 4).map((entry) => ({ score: entry.score, x: entry.x, y: entry.y }))).toEqual([
        { score: 9, x: null, y: null },
        { score: 10, x: 1.5, y: -2 },
        { score: 8, x: null, y: null },
        { score: 7, x: null, y: null },
      ]);
      expect(shots[1]!.id).toBe(originals[0]!.id);
      expect(shots[4]).toMatchObject({ id: originals[2]!.id, score: 10, x: 1.5, y: -2 });
      expect(shots.find((entry) => entry.id === originals[1]!.id)).toMatchObject({ score: 10, recorded: false });
      expect(corrected.participants[0]!.historyComplete).toBe(false);
      expect(corrected.generation).toBe(before.generation);
      expect(corrected.revision).toBeGreaterThan(before.revision);
      expect((await vista.source.snapshot(`${competitionId}:relay`)).revision).toBe(corrected.revision);
      fixture.withdraw(application.id);
      const restored = await vista.source.snapshot(`${competitionId}:relay`);
      expect(restored.participants[0]!.shots).toEqual(originals);
      expect(restored.revision).toBeGreaterThan(corrected.revision);
    },
  );

  it('retries a Jury correction across the board and detailed result boundary before persistence', async () => {
    const fixture = vista.officialSource();
    const before = await vista.source.snapshot(`${competitionId}:relay`);
    fixture.readProjection.mockImplementationOnce(async () => {
      const previous = await fixture.reader.getDisplayByEvent(eventId);
      fixture.apply([
        {
          operation: 'REPLACE',
          shotIndex: 0,
          scoreX10: 90,
          decimalScore: 9.4,
          innerTen: false,
          sourceShotId: fixture.observations[0]![0]!.shotId,
          evidenceReference: 'New Jury decision during acquisition',
        },
      ]);
      return previous;
    });
    const corrected = await vista.source.snapshot(`${competitionId}:relay`);
    expect(corrected.participants[0]!.total).toBe(599);
    expect(corrected.participants[0]!.shots[0]).toMatchObject({ score: 9, corrected: true });
    expect(corrected.ranking!.rows[0]!.total).toBe(599);
    expect(corrected.revision).toBe(before.revision + 1);
    const saved = JSON.parse(
      (
        vista.db.prepare('SELECT snapshot_json FROM vista_competition_sources WHERE id = ?').get(competitionId) as {
          snapshot_json: string;
        }
      ).snapshot_json,
    );
    expect(saved.participants[0].total).toBe(599);
    expect(saved.participants[0].shots[0].score).toBe(9);
    expect(saved.eventRanking.rows[0].total).toBe(599);
  });

  it('counts an inserted shot without counting a padded unused result slot as a real zero', async () => {
    const fixture = vista.officialSource('BP60', 1, 59);
    const before = await vista.source.snapshot(`${competitionId}:relay`);
    expect(before.participants[0]).toMatchObject({ shotCount: 59, total: 590 });
    expect(before.participants[0]!.shots).toHaveLength(59);
    const application = fixture.apply([
      {
        operation: 'INSERT_MISSING',
        shotIndex: 0,
        scoreX10: 90,
        decimalScore: null,
        innerTen: false,
        sourceShotId: null,
        evidenceReference: 'Missing original shot',
      },
    ]);
    const corrected = await vista.source.snapshot(`${competitionId}:relay`);
    expect(corrected.participants[0]).toMatchObject({ shotCount: 60, total: 599, historyComplete: false });
    expect(corrected.participants[0]!.shots).toHaveLength(60);
    expect(corrected.participants[0]!.shots[0]).toMatchObject({ score: 9, x: null, y: null, corrected: true });
    expect(corrected.participants[0]!.series.map((series) => series.total)).toEqual([99, 100, 100, 100, 100, 100]);
    expect(corrected.participants[0]!.shots.filter((entry) => entry.score === 0)).toEqual([]);
    fixture.withdraw(application.id);
    expect((await vista.source.snapshot(`${competitionId}:relay`)).participants[0]).toMatchObject({
      shotCount: 59,
      total: 590,
    });
  });

  it('keeps a result without source identity unknown instead of certifying zero shots', async () => {
    const fixture = vista.officialSource();
    fixture.readProjection.mockImplementation(async () =>
      (await fixture.reader.getDisplayByEvent(eventId)).map((result) => ({
        ...result,
        shots: result.shots.map((entry) => ({ ...entry, sourceShotId: null, sourceShotIndex: null, corrected: false })),
      })),
    );
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    expect(result.participants[0]).toMatchObject({ total: 600, shotCount: null, historyComplete: false });
    expect(result.participants[0]!.shots.filter((entry) => entry.recorded)).toEqual([]);
  });

  it('applies official corrections to the original shot and series slots when history has gaps', async () => {
    vista.seedQualificationEvent();
    vista.db
      .prepare(
        'INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail, source_competition_id, source_lane_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run('result', eventId, participantId, 'Athlete', 1, 17, '[8,9]', competitionId, laneId);
    const snapshot = control(vista.registry);
    fire(snapshot);
    snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
    snapshot.competitions[0]!.finishedAt = publishedAt;
    snapshot.lanes[0]!.competitionState!.currentSeries.index = 1;
    snapshot.lanes[0]!.score!.stages[0]!.series[0]!.seriesIndex = 1;
    const received = { ...shot(), seriesIndex: 1, shotNumberInSeries: 2 };
    vista.journal.append(received);
    vista.board.mockResolvedValue({
      eventId,
      resultScope: 'QUALIFICATION',
      snapshotRevision: 'corrected',
      checkedAt: publishedAt,
      state: 'OFFICIAL',
      postedAt: publishedAt,
      protestEndsAt: null,
      results: [
        {
          resultId: 'result',
          rank: 1,
          playerName: 'Athlete',
          affiliation: '',
          totalScore: 17,
          entryStatus: 'COMPETING' as const,
          classificationCode: null,
        },
      ],
    });
    const correctedShots = Array<number>(60).fill(10);
    correctedShots[0] = 8;
    correctedShots[11] = 9;
    const corrected = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaOperationSources(vista.db),
      vista.registry,
      vista.journal,
      { getSnapshot: vista.board },
      identity,
      () => vista.checkedAt,
      async () => [
        {
          resultId: 'result',
          participantId,
          familyName: null,
          rankingShots: [],
          shots: correctedShots.map((score, index) => ({
            score,
            sourceShotId: index === 11 ? received.shotId : null,
            sourceShotIndex: index,
            corrected: index === 11,
          })),
          seriesScores: [98, 99, 100, 100, 100, 100],
          status: 'confirmed',
        },
      ],
    );
    corrected.observe(snapshot);
    const result = await corrected.snapshot(`${competitionId}:relay`);
    expect(result.participants[0]!.historyComplete).toBe(false);
    expect(result.participants[0]!.shots).toEqual([
      expect.objectContaining({ id: received.shotId, score: 9, corrected: true }),
    ]);
    expect(result.participants[0]!.series).toEqual(
      [98, 99, 100, 100, 100, 100].map((total, index) => ({ stage: 1, index, total })),
    );
  });

  it('keeps qualification scores separate when the same athlete has a result from another competition', async () => {
    vista.seedQualificationEvent();
    vista.db
      .prepare(
        'INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail, source_competition_id, source_lane_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run('replacement-result', eventId, participantId, 'Athlete', 1, 600, '[]', randomUUID(), laneId);
    const snapshot = control(vista.registry);
    fire(snapshot);
    snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
    snapshot.competitions[0]!.finishedAt = publishedAt;
    vista.board.mockResolvedValue({
      eventId,
      resultScope: 'QUALIFICATION',
      snapshotRevision: 'replacement',
      checkedAt: publishedAt,
      state: 'OFFICIAL',
      postedAt: publishedAt,
      protestEndsAt: null,
      results: [
        {
          resultId: 'replacement-result',
          rank: 1,
          playerName: 'Athlete',
          affiliation: '',
          totalScore: 600,
          entryStatus: 'COMPETING' as const,
          classificationCode: null,
        },
      ],
    });
    vista.source.observe(snapshot);
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    expect(result.participants[0]!.total).toBe(10.4);
    expect(result.ranking).toMatchObject({
      kind: 'live',
      state: 'DRAFT',
      rows: [expect.objectContaining({ total: 10.4 })],
    });
  });

  it.each(['reset', 'replacement', 'partial replacement'] as const)(
    'preserves corrected archived scores as unverified after a %s',
    async (change) => {
      vista.seedQualificationEvent();
      vista.db
        .prepare(
          'INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail, source_competition_id, source_lane_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('result', eventId, participantId, 'Athlete', 1, 8.4, '[10.4]', competitionId, laneId);
      const snapshot = control(vista.registry);
      fire(snapshot);
      snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
      snapshot.competitions[0]!.finishedAt = publishedAt;
      const finalCommand = randomUUID();
      snapshot.lanes[0]!.competitionState!.phase = 'FINISHED';
      snapshot.lanes[0]!.competitionState!.finalSnapshotCommandId = finalCommand;
      snapshot.lanes[0]!.score!.finalSnapshotCommandId = finalCommand;
      if (change === 'partial replacement') {
        const other = structuredClone(snapshot.lanes[0]!);
        other.laneId = randomUUID();
        other.competitionState!.laneId = other.laneId;
        other.assignment!.laneId = other.laneId;
        other.assignment!.athlete!.id = randomUUID();
        other.score!.laneId = other.laneId;
        snapshot.competitions[0]!.laneIds.push(other.laneId);
        snapshot.lanes.push(other);
        seedParticipant(vista.db, { id: other.assignment!.athlete!.id, event_id: eventId, player_name: 'Other' });
        vista.db
          .prepare(
            'INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail, source_competition_id, source_lane_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
          )
          .run(
            'other-result',
            eventId,
            other.assignment!.athlete!.id,
            'Other',
            1,
            7,
            '[10.4]',
            competitionId,
            other.laneId,
          );
      }
      vista.board.mockResolvedValue({
        eventId,
        resultScope: 'QUALIFICATION',
        snapshotRevision: 'original',
        checkedAt: publishedAt,
        state: 'OFFICIAL',
        postedAt: publishedAt,
        protestEndsAt: null,
        results: [
          {
            resultId: 'result',
            rank: 1,
            playerName: 'Athlete',
            affiliation: '',
            totalScore: 8.4,
            entryStatus: 'COMPETING' as const,
            classificationCode: null,
          },
        ],
      });
      if (change === 'partial replacement') {
        const firstBoard = await vista.board(eventId, 'QUALIFICATION');
        firstBoard.results.push({
          resultId: 'other-result',
          rank: 2,
          playerName: 'Other',
          affiliation: '',
          totalScore: 7,
          entryStatus: 'COMPETING' as const,
          classificationCode: null,
        });
        vista.board.mockResolvedValue(firstBoard);
      }
      vista.source.observe(snapshot);
      const published = await vista.source.snapshot(`${competitionId}:relay`);
      let nextRun: Awaited<ReturnType<typeof vista.source.snapshot>> | undefined;
      if (change === 'reset') {
        const reset = control(vista.registry);
        reset.competitions[0]!.publishedAt = '2026-09-11T00:00:02.000Z';
        reset.lanes[0]!.competitionState!.publishedAt = reset.competitions[0]!.publishedAt;
        reset.lanes[0]!.score!.publishedAt = reset.competitions[0]!.publishedAt;
        reset.lastCommand = {
          commandId: randomUUID(),
          competitionId,
          action: 'reset-session',
          success: true,
          lanes: [{ laneId, status: 'done' }],
        };
        vista.source.observe(reset);
        const nextSubject = vista.source
          .catalog()
          .subjects.find((subject) => subject.id.includes(':reset:') && subject.id.endsWith(':relay'))!;
        fire(reset);
        reset.competitions[0]!.publishedAt = '2026-09-11T00:00:03.000Z';
        reset.competitions[0]!.phase = 'MATCH_COMPLETE';
        reset.competitions[0]!.finishedAt = reset.competitions[0]!.publishedAt;
        reset.lanes[0]!.competitionState!.publishedAt = reset.competitions[0]!.publishedAt;
        reset.lanes[0]!.score!.publishedAt = reset.competitions[0]!.publishedAt;
        vista.source.observe(reset);
        nextRun = await vista.source.snapshot(nextSubject.id);
      } else {
        vista.db
          .prepare('UPDATE results SET source_competition_id = ? WHERE participant_id = ?')
          .run(randomUUID(), participantId);
      }
      expect(nextRun?.ranking?.kind).toBe(change === 'reset' ? 'live' : undefined);
      expect(nextRun?.participants[0]?.total).toBe(change === 'reset' ? 10.4 : undefined);
      const laterBoard = await vista.board(eventId, 'QUALIFICATION');
      vista.board.mockResolvedValue({
        ...laterBoard,
        snapshotRevision: 'later',
        results: laterBoard.results.map((row) => (row.resultId === 'result' ? { ...row, totalScore: 600 } : row)),
      });
      const archived = await vista.source.snapshot(`${competitionId}:relay`);
      expect(archived.participants[0]).toMatchObject({ total: 8.4, dataState: 'stale', clock: null });
      expect(archived.ranking!.state).toBe('UNVERIFIED');
      expect(archived.ranking!.rows[0]!.total).toBe(8.4);
      expect(archived.revision).toBeGreaterThan(published.revision);
      expect((await vista.source.snapshot(`${competitionId}:relay`)).revision).toBe(archived.revision);
    },
  );

  it('retries changing result boundaries and preserves authoritative totals, ranks and publication as one unit', async () => {
    seedChampionship(vista.db, { id: championshipId, name: 'Championship', date: '2026-09-11', venue: 'Range' });
    seedEvent(vista.db, {
      id: eventId,
      championship_id: championshipId,
      name: 'Beam Rifle',
      event_type: 'BR60S',
      round: 'Qualification',
    });
    seedParticipant(vista.db, { id: participantId, event_id: eventId, player_name: 'Athlete' });
    const earlierParticipant = randomUUID();
    seedParticipant(vista.db, { id: earlierParticipant, event_id: eventId, player_name: 'Earlier relay' });
    vista.db
      .prepare(
        'INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail, source_competition_id, source_lane_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run('earlier-result', eventId, earlierParticipant, 'Earlier relay', 1, 500, '[]', randomUUID(), laneId);
    vista.db
      .prepare(
        'INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail, source_competition_id, source_lane_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run('result', eventId, participantId, 'Athlete', 1, 8.4, '[10.4]', competitionId, laneId);
    const snapshot = control(vista.registry);
    vista.source.observe(snapshot);
    vista.journal.append(shot());
    fire(snapshot);
    vista.source.observe(snapshot);
    snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
    snapshot.competitions[0]!.finishedAt = publishedAt;
    const finalCommand = randomUUID();
    snapshot.lanes[0]!.competitionState!.phase = 'FINISHED';
    snapshot.lanes[0]!.competitionState!.finalSnapshotCommandId = finalCommand;
    snapshot.lanes[0]!.score!.finalSnapshotCommandId = finalCommand;
    vista.source.observe(snapshot);
    let reads = 0;
    vista.board.mockImplementation(async () => {
      if (reads++ === 0)
        vista.db.prepare("UPDATE participants SET affiliation = 'New club' WHERE id = ?").run(participantId);
      return {
        eventId,
        resultScope: 'QUALIFICATION',
        snapshotRevision: 'approved',
        checkedAt: publishedAt,
        state: 'OFFICIAL',
        postedAt: publishedAt,
        protestEndsAt: null,
        results: [
          {
            resultId: 'result',
            rank: 7,
            playerName: 'Athlete',
            affiliation: 'New club',
            totalScore: 8.4,
            entryStatus: 'COMPETING' as const,
            classificationCode: null,
          },
        ],
      };
    });
    const result = await vista.source.snapshot(`${competitionId}:event`);
    expect(reads).toBe(2);
    expect(result.ranking).toMatchObject({
      kind: 'competition',
      state: 'OFFICIAL',
      revision: 'approved',
      rows: [{ id: participantId, rank: 7, total: 8.4 }],
    });
    expect(result.participants[0]).toMatchObject({ total: 8.4, affiliation: 'New club' });
    vista.board.mockResolvedValue({ ...(await vista.board(eventId, 'QUALIFICATION')), state: 'REVIEW_REQUIRED' });
    const changed = await vista.source.snapshot(`${competitionId}:event`);
    expect(changed.revision).toBeGreaterThan(result.revision);
    expect(changed.ranking!.state).toBe('REVIEW_REQUIRED');
  });
});
