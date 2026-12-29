// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { VistaSourceHistory } from '@/main/modules/vista/application/VistaSourceHistory';
import { describe, expect, it, vi } from 'vitest';
import { migration088VistaRankingScopes } from '@/main/infrastructure/database/migrations/088_vista_ranking_scopes';
import { SqliteFinalControlRepository } from '@/main/modules/final-control/infra/SqliteFinalControlRepository';
import { DirectorVistaSource } from '@/main/modules/vista/application/DirectorVistaSource';
import { SqliteVistaSourceStore } from '@/main/modules/vista/infra/SqliteVistaSourceStore';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';
import { seedParticipant } from '../../../../helpers/database';

import {
  useDirectorVistaFixture,
  competitionId,
  control,
  eventId,
  fire,
  identity,
  laneId,
  participantId,
  publishedAt,
  shot,
  vistaRecordSources,
} from '../../../../helpers/vista/directorVistaFixture';

// Director Vista source: relay and event ranking scopes.
describe('Director Vista source', () => {
  const vista = useDirectorVistaFixture();

  it('loads only the legacy reset snapshots together and keeps missing archives unavailable', () => {
    vista.source.observe(control(vista.registry));
    const store = new SqliteVistaSourceStore(vista.db);
    const original = store.row(competitionId)!.source;
    const legacy = { ...original, frozenShotIds: [], frozenOperations: null, eventId: null };
    store.upsertSource('first', legacy);
    store.upsertSource('excluded', { ...legacy, reason: 'Unsupported' });
    store.upsertSource('second', legacy);
    const read = vi.spyOn(SqliteVistaSourceStore.prototype, 'snapshotJson');
    try {
      const subjects = vista.source.catalog().subjects.filter((subject) => subject.id.endsWith(':relay'));
      expect(read.mock.calls).toEqual([[['first', 'second']]]);
      expect(subjects.map(({ id, availability }) => [id, availability])).toEqual([
        [`${competitionId}:relay`, 'available'],
        ['first:relay', 'unsupported'],
        ['excluded:relay', 'unsupported'],
        ['second:relay', 'unsupported'],
      ]);
      expect(subjects[2]!.reason).toBe('Unsupported');
    } finally {
      read.mockRestore();
    }
  });

  it('keeps explicit relay and event scopes through finish, corrections, restart and result replacement', async () => {
    vista.seedQualificationEvent();
    const earlierParticipant = randomUUID();
    seedParticipant(vista.db, { id: earlierParticipant, event_id: eventId, player_name: 'Earlier relay' });
    const insertResult = vista.db.prepare(
      'INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail, source_competition_id, source_lane_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    );
    insertResult.run('earlier', eventId, earlierParticipant, 'Earlier relay', 1, 600, '[]', randomUUID(), laneId);
    insertResult.run('selected', eventId, participantId, 'Athlete', 2, 590, '[]', competitionId, laneId);
    const eventBoard: ResultBoardSnapshotDto = {
      eventId,
      resultScope: 'QUALIFICATION',
      snapshotRevision: 'first',
      checkedAt: publishedAt,
      state: 'OFFICIAL',
      postedAt: publishedAt,
      protestEndsAt: null,
      results: [
        {
          resultId: 'earlier',
          rank: 1,
          playerName: 'Earlier relay',
          affiliation: '',
          totalScore: 600,
          entryStatus: 'COMPETING' as const,
          classificationCode: null,
        },
        {
          resultId: 'selected',
          rank: 2,
          playerName: 'Athlete',
          affiliation: '',
          totalScore: 590,
          entryStatus: 'COMPETING' as const,
          classificationCode: null,
        },
      ],
    };
    vista.board.mockReturnValue(eventBoard);
    const snapshot = control(vista.registry);
    fire(snapshot);
    vista.source.observe(snapshot);
    const relayId = `${competitionId}:relay`;
    const eventSubjectId = `${competitionId}:event`;
    expect(vista.source.catalog().subjects.map((subject) => ({ id: subject.id, label: subject.label }))).toEqual([
      { id: relayId, label: expect.stringContaining('Current competition') },
      { id: eventSubjectId, label: expect.stringContaining('Event results · all relays') },
    ]);
    const relay = await vista.source.snapshot(relayId);
    const event = await vista.source.snapshot(eventSubjectId);
    expect(relay.ranking!.rows.map((row) => row.id)).toEqual([participantId]);
    expect(event.ranking!.rows.map((row) => row.id)).toEqual([earlierParticipant, participantId]);
    expect(event.revision).toBe(relay.revision);
    expect(event.generation).not.toBe(relay.generation);
    expect(vista.db.prepare('SELECT count(*) AS count FROM vista_competition_sources').get()).toEqual({ count: 1 });

    snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
    snapshot.competitions[0]!.finishedAt = publishedAt;
    vista.source.observe(snapshot);
    const finishedRelay = await vista.source.snapshot(relayId);
    const links = vi.spyOn(VistaSourceHistory.prototype, 'resultLinks');
    const observations = vi.spyOn(VistaSourceHistory.prototype, 'observations');
    const operations = vi.spyOn(VistaSourceHistory.prototype, 'operations');
    const finishedEvent = await vista.source.snapshot(eventSubjectId);
    expect(links).toHaveBeenCalledTimes(1);
    expect(observations).toHaveBeenCalledTimes(1);
    expect(operations).toHaveBeenCalledTimes(1);
    links.mockRestore();
    observations.mockRestore();
    operations.mockRestore();
    expect(finishedRelay).toMatchObject({
      subjectId: relayId,
      generation: relay.generation,
      ranking: { kind: 'live', rows: [{ id: participantId, rank: 1, total: 590 }] },
    });
    expect(finishedEvent).toMatchObject({
      subjectId: eventSubjectId,
      generation: event.generation,
      ranking: {
        kind: 'competition',
        state: 'OFFICIAL',
        rows: [{ id: earlierParticipant }, { id: participantId, rank: 2 }],
      },
    });
    eventBoard.snapshotRevision = 'corrected';
    eventBoard.results[1]!.totalScore = 580;
    const correctedRelay = await vista.source.snapshot(relayId);
    const correctedEvent = await vista.source.snapshot(eventSubjectId);
    expect(correctedRelay.ranking!.rows).toEqual([expect.objectContaining({ total: 580, rank: 1 })]);
    expect(correctedEvent.ranking!.rows[1]).toMatchObject({ total: 580, rank: 2 });
    expect(correctedRelay.revision).toBeGreaterThan(finishedRelay.revision);

    vista.source = new DirectorVistaSource(
      new SqliteVistaSourceStore(vista.db),
      vistaRecordSources(vista.db),
      vista.registry,
      vista.journal,
      vista.boardsForVista,
      identity,
      () => vista.checkedAt,
    );
    expect(await vista.source.snapshot(relayId)).toEqual(correctedRelay);
    expect(await vista.source.snapshot(eventSubjectId)).toEqual(correctedEvent);
    vista.db.prepare('UPDATE results SET source_competition_id = ? WHERE id = ?').run(randomUUID(), 'selected');
    eventBoard.snapshotRevision = 'replacement';
    eventBoard.results[1]!.totalScore = 610;
    const archivedRelay = await vista.source.snapshot(relayId);
    const archivedEvent = await vista.source.snapshot(eventSubjectId);
    expect(archivedRelay.ranking).toMatchObject({ state: 'UNVERIFIED', rows: [{ id: participantId, total: 580 }] });
    expect(archivedEvent.ranking).toMatchObject({
      state: 'UNVERIFIED',
      rows: [{ id: earlierParticipant }, { id: participantId, total: 580 }],
    });
    expect(archivedEvent.revision).toBe(archivedRelay.revision);
    expect((await vista.source.snapshot(relayId)).revision).toBe(archivedRelay.revision);
  });

  it('does not substitute relay standings when event results have not been acquired', async () => {
    vista.seedQualificationEvent();
    const snapshot = control(vista.registry);
    fire(snapshot);
    vista.source.observe(snapshot);
    expect((await vista.source.snapshot(`${competitionId}:relay`)).ranking!.rows).toHaveLength(1);
    await expect(vista.source.snapshot(`${competitionId}:event`)).rejects.toThrow(
      'Event results have not been acquired',
    );
    await expect(vista.source.snapshot(competitionId)).rejects.toThrow('Select a current competition or event-results');
  });

  it.each(['published', 'reset archive'] as const)(
    'migrates a legacy %s without losing corrected scores or reusing event places for the relay',
    async (kind) => {
      vista.seedQualificationEvent();
      vista.db
        .prepare(
          'INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail, source_competition_id, source_lane_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run('result', eventId, participantId, 'Athlete', 2, 8.4, '[10.4]', competitionId, laneId);
      vista.board.mockReturnValue({
        eventId,
        resultScope: 'QUALIFICATION',
        snapshotRevision: 'official-correction',
        checkedAt: publishedAt,
        state: 'OFFICIAL',
        postedAt: publishedAt,
        protestEndsAt: null,
        results: [
          {
            resultId: 'result',
            rank: 7,
            playerName: 'Athlete',
            affiliation: '',
            totalScore: 8.4,
            entryStatus: 'COMPETING' as const,
            classificationCode: null,
          },
        ],
      });
      const snapshot = control(vista.registry);
      fire(snapshot);
      snapshot.competitions[0]!.phase = 'MATCH_COMPLETE';
      snapshot.competitions[0]!.finishedAt = publishedAt;
      vista.source.observe(snapshot);
      await vista.source.snapshot(`${competitionId}:event`);
      const stored = vista.db
        .prepare('SELECT source_json, snapshot_json FROM vista_competition_sources WHERE id = ?')
        .get(competitionId) as {
        source_json: string;
        snapshot_json: string;
      };
      const { eventRanking, ...canonical } = JSON.parse(stored.snapshot_json);
      const legacy = { ...canonical, ranking: eventRanking };
      const savedSource = JSON.parse(stored.source_json);
      delete savedSource.frozenOperations;
      if (kind === 'reset archive') savedSource.frozenShotIds = [];
      vista.db
        .prepare('UPDATE vista_competition_sources SET source_json = ?, snapshot_json = ? WHERE id = ?')
        .run(JSON.stringify(savedSource), JSON.stringify(legacy), competitionId);
      vista.db.transaction(() => migration088VistaRankingScopes.up(vista.db))();
      const migrated = JSON.parse(
        (
          vista.db.prepare('SELECT snapshot_json FROM vista_competition_sources WHERE id = ?').get(competitionId) as {
            snapshot_json: string;
          }
        ).snapshot_json,
      );
      expect(migrated.eventRanking).toEqual(legacy.ranking);
      expect(migrated.ranking).toMatchObject({
        kind: 'live',
        state: 'UNVERIFIED',
        rows: [{ id: participantId, rank: null, total: 8.4 }],
      });
      expect(migrated.participants).toEqual(legacy.participants);
      expect(migrated.revision).toBeGreaterThan(legacy.revision);
      if (kind === 'published') vista.db.prepare('UPDATE results SET source_competition_id = ?').run(randomUUID());
      vista.source = new DirectorVistaSource(
        new SqliteVistaSourceStore(vista.db),
        vistaRecordSources(vista.db),
        vista.registry,
        vista.journal,
        vista.boardsForVista,
        identity,
        () => vista.checkedAt,
      );
      expect(
        vista.source.catalog().subjects.find((subject) => subject.id === `${competitionId}:relay`)?.availability,
      ).toBe('available');
      const relay = await vista.source.snapshot(`${competitionId}:relay`);
      const event = await vista.source.snapshot(`${competitionId}:event`);
      expect(relay.ranking).toMatchObject({ state: 'UNVERIFIED', rows: [{ rank: null, total: 8.4 }] });
      expect(event.ranking).toMatchObject({ state: 'UNVERIFIED', rows: [{ rank: 7, total: 8.4 }] });
      expect(event.revision).toBe(relay.revision);
      expect((await vista.source.snapshot(`${competitionId}:relay`)).revision).toBe(relay.revision);
      expect((await vista.source.snapshot(`${competitionId}:event`)).revision).toBe(event.revision);
    },
  );

  it('migrates legacy live standings without presenting them as event results', async () => {
    const snapshot = control(vista.registry);
    fire(snapshot);
    vista.source.observe(snapshot);
    const before = await vista.source.snapshot(`${competitionId}:relay`);
    const stored = vista.db
      .prepare('SELECT snapshot_json FROM vista_competition_sources WHERE id = ?')
      .get(competitionId) as { snapshot_json: string };
    const legacy = JSON.parse(stored.snapshot_json);
    delete legacy.eventRanking;
    vista.db
      .prepare('UPDATE vista_competition_sources SET snapshot_json = ? WHERE id = ?')
      .run(JSON.stringify(legacy), competitionId);
    migration088VistaRankingScopes.up(vista.db);
    expect((await vista.source.snapshot(`${competitionId}:relay`)).ranking).toEqual(before.ranking);
    await expect(vista.source.snapshot(`${competitionId}:event`)).rejects.toThrow(
      'Event results have not been acquired',
    );
  });

  it.each(['BR60S', 'BR60S_FINAL'])('excludes classified athletes from live %s places', async (eventCode) => {
    vista.seedQualificationEvent(eventCode);
    vista.db.prepare("UPDATE participants SET entry_status = 'DSQ' WHERE id = ?").run(participantId);
    const snapshot = control(vista.registry, eventCode);
    if (eventCode.endsWith('_FINAL'))
      new SqliteFinalControlRepository(vista.db).appendDecision({
        id: randomUUID(),
        competitionId,
        eventId,
        competitionTypeId: eventCode,
        participantCount: 2,
        afterShot: 24,
        rank: 2,
        selectedLaneId: laneId,
        scoreSnapshot: [],
        tiedLaneIds: [],
        resolution: 'CLEAR_LOWEST',
        resolutionStatement: null,
        officialName: 'Official',
        ruleReference: 'Final',
        recordedAt: publishedAt,
      });
    fire(snapshot);
    const competing = structuredClone(snapshot.lanes[0]!);
    competing.laneId = randomUUID();
    competing.competitionState!.laneId = competing.laneId;
    competing.assignment!.laneId = competing.laneId;
    competing.assignment!.athlete!.id = randomUUID();
    competing.assignment!.athlete!.name = 'Competing';
    competing.score!.laneId = competing.laneId;
    competing.score!.totalScoreX10 = 90;
    snapshot.competitions[0]!.laneIds.push(competing.laneId);
    snapshot.lanes.push(competing);
    vista.source.observe(snapshot);
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    expect(result.ranking!.rows).toEqual([
      expect.objectContaining({
        id: competing.assignment!.athlete!.id,
        rank: eventCode.endsWith('_FINAL') ? null : 1,
        classification: null,
      }),
      expect.objectContaining({ id: participantId, rank: null, classification: 'DSQ' }),
    ]);
  });

  it('uses complete source inner-ten evidence to resolve full-ring live ties', async () => {
    const snapshot = control(vista.registry, 'BP60');
    fire(snapshot);
    const second = structuredClone(snapshot.lanes[0]!);
    second.laneId = randomUUID();
    second.competitionState!.laneId = second.laneId;
    second.competitionState!.sessionId = randomUUID();
    second.assignment!.laneId = second.laneId;
    second.assignment!.athlete!.id = randomUUID();
    second.assignment!.athlete!.name = 'More inner tens';
    second.score!.laneId = second.laneId;
    second.score!.sessionId = second.competitionState!.sessionId;
    snapshot.competitions[0]!.laneIds.push(second.laneId);
    snapshot.lanes.push(second);
    for (const [index, lane] of snapshot.lanes.entries()) {
      lane.competitionState!.currentSeries = { index: 5, shotsRecorded: 10, maxShots: 10 };
      lane.score!.totalShotCount = 60;
      lane.score!.totalScoreX10 = 6000;
      lane.score!.stages[0]!.stageTotalX10 = 6000;
      lane.score!.stages[0]!.series = Array.from({ length: 6 }, (_, seriesIndex) => ({
        seriesIndex,
        shots: Array<number>(10).fill(100),
        seriesTotalX10: 1000,
        isComplete: true,
      }));
      for (let position = 0; position < 60; position++)
        vista.journal.append({
          ...shot(),
          laneId: lane.laneId,
          sessionId: lane.competitionState!.sessionId,
          effectiveScoreX10: 100,
          deviceScoreX10: 104,
          targetProfileId: 'JRSF_BEAM_PISTOL_10M',
          seriesIndex: Math.floor(position / 10),
          shotNumberInSeries: (position % 10) + 1,
          innerTen: index === 1 && position === 0,
        });
    }
    vista.source.observe(snapshot);
    const result = await vista.source.snapshot(`${competitionId}:relay`);
    expect(result.ranking!.rows.map((row) => ({ id: row.id, rank: row.rank }))).toEqual([
      { id: second.assignment!.athlete!.id, rank: 1 },
      { id: participantId, rank: 2 },
    ]);
    vista.db
      .prepare(
        'DELETE FROM mqtt_competition_shot_observations WHERE lane_id = ? AND series_index = 0 AND shot_number_in_series = 1',
      )
      .run(second.laneId);
    const incomplete = await vista.source.snapshot(`${competitionId}:relay`);
    expect(incomplete.ranking!.rows.map((row) => row.rank)).toEqual([null, null]);
  });

  it('refuses a snapshot once the bound event names another competition type', async () => {
    vista.seedQualificationEvent();
    const snapshot = control(vista.registry);
    fire(snapshot);
    vista.source.observe(snapshot);
    const bound = await vista.source.snapshot(`${competitionId}:relay`);
    expect(bound.participants.map((participant) => participant.id)).toEqual([participantId]);

    vista.db.prepare('UPDATE events SET event_type = ? WHERE id = ?').run('BP60', eventId);

    await expect(vista.source.snapshot(`${competitionId}:relay`)).rejects.toThrow(
      'The event binding no longer matches the selected competition',
    );
  });
});
