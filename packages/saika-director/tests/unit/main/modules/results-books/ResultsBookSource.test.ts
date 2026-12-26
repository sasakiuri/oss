// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { IResultsBookResultSnapshotSource, ResultsBookProjectedResult } from '@/main/modules/results-books';
import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import { ResultsBookSource } from '@/main/modules/results-books';
import { createResultStorage } from '@/main/composition/createResultStorage';
import { SqliteStartListScheduleReader } from '@/main/modules/start-lists/infra/SqliteStartListScheduleReader';
import type { ResultScope } from '@/shared/ipc/contracts';

import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';

const CHAMPIONSHIP_ID = 'c0000000-0000-4000-8000-000000000000';
// Events share sort orders so that their IDs decide the order.
const MIXED = 'e1000000-0000-4000-8000-000000000000';
const FINAL = 'e2000000-0000-4000-8000-000000000000';
const QUALIFICATION = 'e3000000-0000-4000-8000-000000000000';
const ELIMINATION = 'e4000000-0000-4000-8000-000000000000';
const EMPTY = 'e5000000-0000-4000-8000-000000000000';
const REVISION = 'a'.repeat(64);

function projected(
  resultId: string,
  participantId: string,
  rank: number,
  totalScore: number,
  extra: Partial<ResultsBookProjectedResult> = {},
): ResultsBookProjectedResult {
  return {
    resultId,
    participantId,
    subjectKind: 'INDIVIDUAL',
    rank,
    playerName: `Projected ${resultId}`,
    affiliation: 'Club',
    totalScore,
    classificationCode: null,
    status: 'confirmed',
    ...extra,
  };
}

const snapshotResults: Record<string, readonly ResultsBookProjectedResult[]> = {
  [`${MIXED}:FINAL`]: [
    projected('r-mixed-2', 'TEAM:GER-1', 2, 480.2, { subjectKind: 'MIXED_TEAM' }),
    projected('r-mixed-1', 'TEAM:JPN-1', 1, 490.1, { subjectKind: 'MIXED_TEAM' }),
  ],
  [`${FINAL}:FINAL`]: [projected('r-final-1', 'p-final-1', 1, 251.3), projected('r-final-2', 'p-final-2', 2, 250.8)],
  [`${QUALIFICATION}:QUALIFICATION`]: [
    projected('r-qual-1', 'p-qual-1', 2, 620.1),
    projected('r-qual-dsq', 'p-unknown', 0, 0, { classificationCode: 'DSQ', status: 'published' }),
    projected('r-qual-2', 'p-qual-2', 1, 621),
    projected('r-qual-unlisted', 'p-unlisted', 3, 610.4),
  ],
  [`${ELIMINATION}:QUALIFICATION`]: [projected('r-elim-q', 'p-elim-1', 1, 600.5)],
  [`${ELIMINATION}:FINAL`]: [projected('r-elim-f', 'p-elim-1', 3, 230.4)],
};

const snapshots: IResultsBookResultSnapshotSource = {
  load(eventId: string, resultScope: ResultScope) {
    const results = snapshotResults[`${eventId}:${resultScope}`];
    if (!results) throw new Error(`No ${resultScope} result list for ${eventId}`);
    return {
      eventId,
      resultScope,
      snapshotRevision: REVISION,
      officialPublicationRevision: eventId === FINAL ? null : REVISION,
      qualification: [],
      officialCurrent: eventId !== FINAL,
      publicationIssues: [],
      results,
    };
  },
};

function resultsBookSource(db: Database.Database) {
  return new ResultsBookSource(
    new SqliteChampionshipRecordReader(db),
    new SqliteStartListScheduleReader(db),
    createResultStorage(db).eventResultRows,
    snapshots,
    [],
  );
}

describe('Results Book source', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  function championshipDatabase(): Database.Database {
    const db = migratedDatabase();
    database = db;
    seedChampionship(db, { id: CHAMPIONSHIP_ID, name: 'Spring Cup', date: '2026-04-01', venue: 'Range B' });
    const event = (id: string, name: string, round: string, sortOrder: number) =>
      seedEvent(db, { id, championship_id: CHAMPIONSHIP_ID, name, event_type: 'AR60', round, sort_order: sortOrder });
    event(QUALIFICATION, 'Qualification event', 'Qualification', 1);
    event(FINAL, 'Final event', 'Final', 0);
    event(MIXED, 'Mixed Team event', 'Qualification', 0);
    event(ELIMINATION, 'Elimination event', 'Elimination', 2);
    event(EMPTY, 'Event without results', 'Qualification', 2);
    const participant = (id: string, eventId: string, sortOrder: number, entry: Record<string, string | null>) =>
      seedParticipant(db, {
        id,
        event_id: eventId,
        player_name: `Athlete ${id}`,
        sort_order: sortOrder,
        family_name: `Family ${id}`,
        start_number: `B-${id}`,
        issf_id: `ISSF-${id}`,
        nation_code: 'JPN',
        ...entry,
      });
    participant('p-qual-1', QUALIFICATION, 2, { entry_status: 'COMPETING' });
    participant('p-qual-2', QUALIFICATION, 1, { family_name: null, start_number: null, entry_status: 'RPO' });
    participant('p-final-2', FINAL, 0, { nation_code: null });
    participant('p-final-1', FINAL, 0, { nation_code: 'GER', issf_id: null });
    participant('p-mixed-1', MIXED, 1, { family_name: null });
    participant('p-elim-1', ELIMINATION, 0, {});
    participant('p-empty-1', EMPTY, 0, { family_name: null, start_number: null, nation_code: null });
    const result = db.prepare(
      `INSERT INTO results (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail)
       VALUES (?, ?, ?, ?, 1, ?, '[]')`,
    );
    result.run('r-qual-1', QUALIFICATION, 'p-qual-1', 'Filed name 1', 620.1);
    result.run('r-qual-2', QUALIFICATION, 'p-qual-2', 'Filed name 2', 621);
    result.run('r-elim-q', ELIMINATION, 'p-elim-1', 'Filed elimination', 600.5);
    const final = db.prepare(
      `INSERT INTO final_results (
        id, event_id, participant_id, player_name, affiliation, firing_point_number,
        stage1_shots, stage1_total, stage2_shots, stage2_total, total_score, final_rank, remarks
      ) VALUES (?, ?, ?, ?, 'Club', 1, '[]', 0, '[]', 0, ?, ?, ?)`,
    );
    final.run('r-final-1', FINAL, 'p-final-1', 'Final 1', 251.3, 1, 'Shoot-off 10.4');
    final.run('r-final-2', FINAL, 'p-final-2', 'Final 2', 250.8, 2, '');
    final.run('r-elim-f', ELIMINATION, 'p-elim-1', 'Elimination final', 230.4, 3, 'Eliminated');
    const mixed = db.prepare(
      `INSERT INTO mixed_team_final_results (
        id, event_id, source_competition_id, team_id, team_name, nation_code, member_results_json,
        stage1_total, stage2_total, total_score, final_rank, remarks, created_at
      ) VALUES (?, ?, 'competition', ?, ?, ?, '[]', 0, 0, ?, ?, ?, '2026-04-01T10:00:00.000Z')`,
    );
    mixed.run('r-mixed-1', MIXED, 'JPN-1', 'Japan 1', 'JPN', 490.1, 1, 'Gold match');
    mixed.run('r-mixed-2', MIXED, 'GER-1', 'Germany 1', 'GER', 480.2, 2, '');
    const startList = db.prepare(
      `INSERT INTO start_list_versions (
        id, event_id, version_number, list_kind, discipline_group, distribution_mode, scheduled_start_at,
        publication_due_at, source_snapshot_json, source_hash, findings_json, created_by, created_at
      ) VALUES (?, ?, ?, ?, 'RIFLE_PISTOL', 'PRINTED', ?, '2026-03-31T09:00:00.000Z', '{}', ?, '[]', 'Office', ?)`,
    );
    // The newest version number of any list kind wins; equal numbers fall back to the later row.
    startList.run('s1', QUALIFICATION, 2, 'QUALIFICATION', '2026-04-01T09:00:00.000Z', 'h1', '2026-03-30');
    startList.run('s2', QUALIFICATION, 1, 'QUALIFICATION', '2026-04-01T08:00:00.000Z', 'h2', '2026-03-31');
    startList.run('s3', QUALIFICATION, 2, 'PRE_EVENT_TRAINING', '2026-04-01T07:30:00.000Z', 'h3', '2026-03-29');
    startList.run('s4', FINAL, 1, 'FINAL', '2026-04-01T15:00:00.000Z', 'h4', '2026-03-31');
    return db;
  }

  it('reads each result scope once per edition across claims and Team candidates, including unavailable projections', () => {
    const db = championshipDatabase();
    const championships = new SqliteChampionshipRecordReader(db);
    const rows = createResultStorage(db).eventResultRows;
    const load = vi.fn(snapshots.load);
    const source = new ResultsBookSource(championships, new SqliteStartListScheduleReader(db), rows, { load }, [
      { eligibleRecordResults: () => [] },
    ]);
    const record = source.eligibleRecordResults(CHAMPIONSHIP_ID).find((item) => item.eventId === QUALIFICATION)!;
    expect(record).toBeDefined();
    load.mockClear();
    const subjects = vi.spyOn(rows, 'subjects');
    const events = vi.spyOn(championships, 'events');
    const claim = {
      id: 'claim',
      championshipId: CHAMPIONSHIP_ID,
      source: record,
      code: 'QWR' as const,
      resultBasis: 'QUALIFICATION_OR_ELIMINATION' as const,
      benchmarkScoreX10: 5000,
      ruleReference: '6.14.9',
      claimedBy: 'Jury',
      achievedAt: new Date(),
      createdAt: new Date(),
    };
    const book = source.build(CHAMPIONSHIP_ID, [], [claim]);
    expect(book.findings).not.toContain(
      'Record claim QWR for ' + record.subjectName + ' is not based on the current Official result',
    );
    expect(events).toHaveBeenCalledTimes(1);
    expect(load.mock.calls).toContainEqual([EMPTY, 'QUALIFICATION']);
    expect(load.mock.calls).toContainEqual([ELIMINATION, 'FINAL']);
    expect(load.mock.calls).toContainEqual([ELIMINATION, 'QUALIFICATION']);
    for (const calls of [subjects.mock.calls, load.mock.calls]) {
      expect(new Set(calls.map(([id, scope]) => id + ':' + scope)).size).toBe(calls.length);
    }
    const count = load.mock.calls.length;
    source.build(CHAMPIONSHIP_ID, [], [claim]);
    expect(load).toHaveBeenCalledTimes(count * 2);
  });

  it('composes the book from the events in order, their result scopes, entries and start lists', () => {
    const source = resultsBookSource(championshipDatabase());

    const built = source.build(CHAMPIONSHIP_ID, [], []);

    const content = built.content as {
      championship: unknown;
      competitionSchedule: unknown;
      entriesByCountry: unknown;
      medallistsByName: unknown;
      finalResults: Array<Record<string, unknown> & { results: Array<Record<string, unknown>> }>;
    };
    expect(content.championship).toEqual({
      id: CHAMPIONSHIP_ID,
      name: 'Spring Cup',
      date: '2026-04-01',
      venue: 'Range B',
    });
    expect(content.competitionSchedule).toEqual([
      { eventId: MIXED, eventName: 'Mixed Team event', eventType: 'AR60', scheduledStartAt: null },
      { eventId: FINAL, eventName: 'Final event', eventType: 'AR60', scheduledStartAt: '2026-04-01T15:00:00.000Z' },
      {
        eventId: QUALIFICATION,
        eventName: 'Qualification event',
        eventType: 'AR60',
        scheduledStartAt: '2026-04-01T07:30:00.000Z',
      },
      { eventId: ELIMINATION, eventName: 'Elimination event', eventType: 'AR60', scheduledStartAt: null },
      { eventId: EMPTY, eventName: 'Event without results', eventType: 'AR60', scheduledStartAt: null },
    ]);
    expect(content.entriesByCountry).toEqual([
      { nationCode: '---', athleteCount: 2, entryCount: 2 },
      { nationCode: 'GER', athleteCount: 1, entryCount: 1 },
      { nationCode: 'JPN', athleteCount: 4, entryCount: 4 },
    ]);
    expect(
      content.finalResults.map(({ eventId, scope, rulePackId, projectionIssue, publicationCurrent }) => ({
        eventId,
        scope,
        rulePackId,
        projectionIssue,
        publicationCurrent,
      })),
    ).toEqual([
      { eventId: MIXED, scope: 'FINAL', rulePackId: null, projectionIssue: null, publicationCurrent: true },
      { eventId: FINAL, scope: 'FINAL', rulePackId: null, projectionIssue: null, publicationCurrent: false },
      {
        eventId: QUALIFICATION,
        scope: 'QUALIFICATION',
        rulePackId: null,
        projectionIssue: null,
        publicationCurrent: true,
      },
      { eventId: ELIMINATION, scope: 'FINAL', rulePackId: null, projectionIssue: null, publicationCurrent: true },
      {
        eventId: EMPTY,
        scope: 'QUALIFICATION',
        rulePackId: undefined,
        projectionIssue: `No QUALIFICATION result list for ${EMPTY}`,
        publicationCurrent: false,
      },
    ]);
    expect(content.finalResults[0]!.results).toEqual([
      {
        rank: 1,
        resultId: 'r-mixed-1',
        participantId: 'JPN-1',
        subjectKind: 'MIXED_TEAM',
        name: 'Japan 1',
        familyName: 'JAPAN 1',
        bibNumber: null,
        issfId: null,
        nationCode: 'JPN',
        entryStatus: 'COMPETING',
        totalScore: 490.1,
        classificationCode: null,
        resultStatus: 'confirmed',
        remarks: 'Gold match',
      },
      expect.objectContaining({ resultId: 'r-mixed-2', participantId: 'GER-1', name: 'Germany 1', remarks: '' }),
    ]);
    expect(content.finalResults[1]!.results).toEqual([
      expect.objectContaining({
        resultId: 'r-final-1',
        participantId: 'p-final-1',
        subjectKind: 'INDIVIDUAL',
        name: 'Athlete p-final-1',
        familyName: 'FAMILY P-FINAL-1',
        bibNumber: 'B-p-final-1',
        issfId: null,
        nationCode: 'GER',
        remarks: 'Shoot-off 10.4',
      }),
      expect.objectContaining({ resultId: 'r-final-2', nationCode: null, remarks: '' }),
    ]);
    expect(content.finalResults[2]!.results).toEqual([
      expect.objectContaining({
        rank: 1,
        resultId: 'r-qual-2',
        name: 'Athlete p-qual-2',
        familyName: 'ATHLETE P-QUAL-2',
        bibNumber: null,
        entryStatus: 'RPO',
        remarks: '',
      }),
      expect.objectContaining({ rank: 2, resultId: 'r-qual-1', entryStatus: 'COMPETING' }),
      {
        rank: 3,
        resultId: 'r-qual-unlisted',
        participantId: 'p-unlisted',
        subjectKind: 'INDIVIDUAL',
        name: 'Projected r-qual-unlisted',
        familyName: 'PROJECTED R-QUAL-UNLISTED',
        bibNumber: null,
        issfId: null,
        nationCode: null,
        entryStatus: 'COMPETING',
        totalScore: 610.4,
        classificationCode: null,
        resultStatus: 'confirmed',
        remarks: '',
      },
      expect.objectContaining({ rank: 0, resultId: 'r-qual-dsq', classificationCode: 'DSQ' }),
    ]);
    expect(content.finalResults[3]!.results).toEqual([
      expect.objectContaining({ resultId: 'r-elim-f', name: 'Athlete p-elim-1', remarks: 'Eliminated' }),
    ]);
    expect(content.medallistsByName).toEqual([
      { eventId: MIXED, eventName: 'Mixed Team event', medal: 'GOLD', name: 'Japan 1', nationCode: 'JPN' },
      { eventId: MIXED, eventName: 'Mixed Team event', medal: 'SILVER', name: 'Germany 1', nationCode: 'GER' },
      { eventId: FINAL, eventName: 'Final event', medal: 'GOLD', name: 'Athlete p-final-1', nationCode: 'GER' },
      { eventId: FINAL, eventName: 'Final event', medal: 'SILVER', name: 'Athlete p-final-2', nationCode: null },
      {
        eventId: QUALIFICATION,
        eventName: 'Qualification event',
        medal: 'GOLD',
        name: 'Athlete p-qual-2',
        nationCode: 'JPN',
      },
      {
        eventId: QUALIFICATION,
        eventName: 'Qualification event',
        medal: 'SILVER',
        name: 'Athlete p-qual-1',
        nationCode: 'JPN',
      },
      {
        eventId: QUALIFICATION,
        eventName: 'Qualification event',
        medal: 'BRONZE',
        name: 'Projected r-qual-unlisted',
        nationCode: null,
      },
      {
        eventId: ELIMINATION,
        eventName: 'Elimination event',
        medal: 'BRONZE',
        name: 'Athlete p-elim-1',
        nationCode: 'JPN',
      },
    ]);
    // Participants are listed by event order, then their own order and ID.
    expect(built.findings).toEqual([
      'Event Final event has no Official Final Results publication',
      `Event Event without results result projection is unavailable: No QUALIFICATION result list for ${EMPTY}`,
      'Participant Athlete p-final-2 is missing IOC nation code',
      'Participant Athlete p-mixed-1 is missing family name',
      'Participant Athlete p-qual-2 is missing family name, Bib Number',
      'Participant Athlete p-empty-1 is missing family name, Bib Number, IOC nation code',
    ]);
    expect(built.sourceHash).toBe('493fa7ca4647273310e47fe7a84b2d7a4c012c305ef4024a1c35047534f362f4');
  });

  it('offers the ranked, unclassified results of every scope with filed results as record candidates', () => {
    const source = resultsBookSource(championshipDatabase());

    expect(source.eligibleRecordResults(CHAMPIONSHIP_ID)).toEqual([
      {
        eventId: MIXED,
        eventName: 'Mixed Team event',
        resultScope: 'FINAL',
        resultId: 'r-mixed-2',
        subjectKind: 'MIXED_TEAM',
        subjectId: 'GER-1',
        subjectName: 'Germany 1',
        nationCode: 'GER',
        entryStatus: 'COMPETING',
        scoreX10: 4802,
        snapshotRevision: REVISION,
      },
      expect.objectContaining({ eventId: MIXED, resultId: 'r-mixed-1', subjectId: 'JPN-1', scoreX10: 4901 }),
      {
        eventId: QUALIFICATION,
        eventName: 'Qualification event',
        resultScope: 'QUALIFICATION',
        resultId: 'r-qual-1',
        subjectKind: 'INDIVIDUAL',
        subjectId: 'p-qual-1',
        subjectName: 'Athlete p-qual-1',
        nationCode: 'JPN',
        entryStatus: 'COMPETING',
        scoreX10: 6201,
        snapshotRevision: REVISION,
      },
      expect.objectContaining({ resultId: 'r-qual-2', subjectId: 'p-qual-2', entryStatus: 'RPO' }),
      {
        eventId: QUALIFICATION,
        eventName: 'Qualification event',
        resultScope: 'QUALIFICATION',
        resultId: 'r-qual-unlisted',
        subjectKind: 'INDIVIDUAL',
        subjectId: 'p-unlisted',
        subjectName: 'Projected r-qual-unlisted',
        nationCode: null,
        entryStatus: 'COMPETING',
        scoreX10: 6104,
        snapshotRevision: REVISION,
      },
      expect.objectContaining({ eventId: ELIMINATION, resultScope: 'QUALIFICATION', resultId: 'r-elim-q' }),
      expect.objectContaining({ eventId: ELIMINATION, resultScope: 'FINAL', resultId: 'r-elim-f' }),
    ]);
  });
});
