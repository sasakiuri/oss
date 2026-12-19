import type Database from 'better-sqlite3';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { SqliteStartListScheduleReader } from '@/main/modules/start-lists/infra/SqliteStartListScheduleReader';
import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';
import {
  type IResultsBookQualificationTeamSource,
  type IResultsBookResultSnapshotSource,
  QualificationTeamRecordCandidateSource,
  ResultsBookSource,
} from '@/main/modules/results-books';

import { migratedDatabase, seedChampionship, seedEvent } from '../../../../helpers/database';

const CHAMPIONSHIP_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const OFFICIAL_REVISION = 'a'.repeat(64);

describe('QualificationTeamRecordCandidateSource', () => {
  let database: Database.Database | undefined;

  afterEach(() => database?.close());

  function setup() {
    database = migratedDatabase();
    seedChampionship(database, { id: CHAMPIONSHIP_ID, name: 'Championship', date: '2026-09-01', venue: 'Range' });
    seedEvent(database, {
      id: EVENT_ID,
      championship_id: CHAMPIONSHIP_ID,
      name: '10m Air Rifle Women',
      event_type: 'AR60',
      round: 'Qualification',
      sort_order: 1,
    });
    const revisions: string[] = [];
    const snapshots: IResultsBookResultSnapshotSource = {
      load: vi.fn((eventId, resultScope) => {
        const snapshotRevision = revisions.shift() ?? OFFICIAL_REVISION;
        return {
          eventId,
          resultScope,
          snapshotRevision,
          officialPublicationRevision: OFFICIAL_REVISION,
          qualification: [],
          officialCurrent: snapshotRevision === OFFICIAL_REVISION,
          publicationIssues: [],
          results: [],
        };
      }),
    };
    const team = {
      rank: 1,
      composition: { revision: 1 },
      teamId: 'JPN-WOMEN-A',
      teamName: 'Japan',
      nationCode: 'JPN',
      eligible: true,
      totalScore: 1888.6,
      members: [
        member('33333333-3333-4333-8333-333333333331', 'Aiko Sato', 632.4),
        member('33333333-3333-4333-8333-333333333332', 'Mei Ito', 629.1),
        member('33333333-3333-4333-8333-333333333333', 'Yui Abe', 627.1),
      ],
    };
    const teams: IResultsBookQualificationTeamSource = {
      getQualification: vi.fn(() => [team]),
    };
    return {
      source: new ResultsBookSource(
        new SqliteChampionshipRecordReader(database),
        new SqliteStartListScheduleReader(database),
        { scopes: () => [], subjects: () => [] },
        snapshots,
        [new QualificationTeamRecordCandidateSource(teams)],
      ),
      revisions,
      snapshots,
      team,
      teams,
    };
  }

  it('derives a stable Team result id and an immutable revision from a current Official result', async () => {
    const { source, snapshots, team } = setup();

    const first = await source.eligibleRecordResults(CHAMPIONSHIP_ID);
    const second = await source.eligibleRecordResults(CHAMPIONSHIP_ID);

    expect(first).toHaveLength(1);
    expect(first[0]).toMatchObject({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      subjectKind: 'TEAM',
      subjectId: 'JPN-WOMEN-A',
      subjectName: 'Japan',
      nationCode: 'JPN',
      entryStatus: 'COMPETING',
      scoreX10: 18886,
      members: [
        {
          participantId: '33333333-3333-4333-8333-333333333331',
          playerName: 'Aiko Sato',
          scoreX10: 6324,
        },
        {
          participantId: '33333333-3333-4333-8333-333333333332',
          playerName: 'Mei Ito',
          scoreX10: 6291,
        },
        {
          participantId: '33333333-3333-4333-8333-333333333333',
          playerName: 'Yui Abe',
          scoreX10: 6271,
        },
      ],
    });
    expect(first[0]?.resultId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(first[0]?.snapshotRevision).toMatch(/^[0-9a-f]{64}$/);
    expect(second[0]).toEqual(first[0]);
    expect(snapshots.load).toHaveBeenCalledTimes(2);

    team.members.reverse();
    const reordered = await source.eligibleRecordResults(CHAMPIONSHIP_ID);
    expect(reordered[0]?.snapshotRevision).toBe(first[0]?.snapshotRevision);

    team.composition.revision++;
    expect((await source.eligibleRecordResults(CHAMPIONSHIP_ID))[0]?.snapshotRevision).not.toBe(
      first[0]?.snapshotRevision,
    );
    team.composition.revision--;
    team.teamName = 'Japan A';
    const changed = await source.eligibleRecordResults(CHAMPIONSHIP_ID);
    expect(changed[0]?.resultId).toBe(first[0]?.resultId);
    expect(changed[0]?.snapshotRevision).not.toBe(first[0]?.snapshotRevision);
  });

  it('omits Team candidates while the current result list is not the Official one', async () => {
    const { source, revisions, teams } = setup();
    revisions.push('b'.repeat(64));

    expect(source.eligibleRecordResults(CHAMPIONSHIP_ID)).toEqual([]);
    expect(teams.getQualification).not.toHaveBeenCalled();
  });

  it('defensively rejects a malformed Team result from a replaceable source', async () => {
    const { source, team } = setup();
    team.members.pop();

    expect(source.eligibleRecordResults(CHAMPIONSHIP_ID)).toEqual([]);
  });

  it('lists the candidates of the championship events by sort order, then ID', async () => {
    const { source } = setup();
    const event = (id: string, name: string, sortOrder: number) =>
      seedEvent(database!, {
        id,
        championship_id: CHAMPIONSHIP_ID,
        name,
        event_type: 'AR60',
        round: 'Qualification',
        sort_order: sortOrder,
      });
    event('22222222-2222-4222-8222-222222222223', 'Later ID, same order', 1);
    event('22222222-2222-4222-8222-222222222220', 'Earlier ID, same order', 1);
    event('22222222-2222-4222-8222-222222222221', 'First in order', 0);
    seedChampionship(database!, { id: 'other', name: 'Other', date: '2026-09-01', venue: 'Range' });
    seedEvent(database!, {
      id: 'other-event',
      championship_id: 'other',
      name: 'Other championship',
      event_type: 'AR60',
      round: 'Qualification',
      sort_order: 0,
    });

    expect(source.eligibleRecordResults(CHAMPIONSHIP_ID).map(({ eventId, eventName }) => [eventId, eventName])).toEqual(
      [
        ['22222222-2222-4222-8222-222222222221', 'First in order'],
        ['22222222-2222-4222-8222-222222222220', 'Earlier ID, same order'],
        [EVENT_ID, '10m Air Rifle Women'],
        ['22222222-2222-4222-8222-222222222223', 'Later ID, same order'],
      ],
    );
  });

  it('requires three distinct athlete identities in a Team candidate', async () => {
    const { source, team } = setup();
    team.members[2]!.participantId = team.members[0]!.participantId;

    expect(source.eligibleRecordResults(CHAMPIONSHIP_ID)).toEqual([]);
  });
});

function member(participantId: string, playerName: string, totalScore: number) {
  return {
    participantId,
    playerName,
    familyName: playerName.split(' ').at(-1) ?? playerName,
    nationCode: 'JPN',
    gender: 'F',
    entryStatus: 'COMPETING',
    totalScore,
    classificationCode: null,
    decisionCount: 0,
  };
}
