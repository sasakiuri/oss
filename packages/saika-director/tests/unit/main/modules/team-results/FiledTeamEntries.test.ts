// SPDX-License-Identifier: Apache-2.0
import { expect, it } from 'vitest';
import { allMigrations } from '@/main/infrastructure/database/migrations';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';
import { SqliteFiledTeamEntries } from '@/main/modules/team-results/infra/SqliteFiledTeamEntries';
import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';

it('distinguishes the upgraded roster from first filing and keeps even an individual entry unassigned on re-filing', () => {
  const db = migratedDatabase(101);
  try {
    db.pragma('foreign_keys = ON');
    seedChampionship(db, { id: 'meet', name: 'Office', date: '2026-12-02', venue: 'Records office' });
    seedEvent(db, {
      id: 'event',
      championship_id: 'meet',
      name: 'Archive',
      event_type: 'BP60',
      round: 'Qualification',
    });
    for (const id of ['old', 'individual', 'waiting']) {
      seedParticipant(db, {
        id,
        event_id: 'event',
        player_name: id,
        nation_code: 'JPN',
        gender: 'F',
        team_id: id === 'old' ? 'legacy' : null,
      });
    }
    const file = db.prepare(`INSERT OR REPLACE INTO results
      (id, event_id, participant_id, player_name, relay_number, total_score, shots_detail)
      VALUES (?, 'event', ?, 'Athlete', 1, 10, '[10]')`);
    file.run('original', 'old');
    new MigrationRunner(db).run(allMigrations);
    file.run('first', 'individual');
    db.prepare("UPDATE participants SET team_id='new', nation_code='CAN', gender='X' WHERE event_id='event'").run();
    file.run('replacement', 'old');
    file.run('another', 'individual');
    const entries = new SqliteFiledTeamEntries(db).findByEventId('event');
    expect(entries.get('old')).toMatchObject({
      teamId: 'legacy',
      nationCode: 'JPN',
      gender: 'F',
      source: 'MIGRATED_ROSTER',
    });
    expect(entries.get('individual')).toMatchObject({
      teamId: null,
      nationCode: 'JPN',
      gender: 'F',
      source: 'FIRST_RESULT',
    });
    expect(entries.has('waiting')).toBe(false);
    db.prepare("UPDATE participants SET entry_status='OOC' WHERE event_id='event'").run();
    file.run('updated', 'individual');
    const classifications = db
      .prepare(
        'SELECT participant_id,entry_status,source,source_result_id FROM filed_qualification_entry_statuses ORDER BY participant_id',
      )
      .all();
    expect(classifications).toEqual([
      { participant_id: 'individual', entry_status: 'COMPETING', source: 'FIRST_RESULT', source_result_id: 'first' },
      { participant_id: 'old', entry_status: 'COMPETING', source: 'MIGRATED_ROSTER', source_result_id: 'original' },
    ]);

    const upgraded = new SqliteFiledTeamEntries(db).compositions('event');
    expect(upgraded).toHaveLength(1);
    expect(upgraded[0]).toMatchObject({
      teamId: 'legacy',
      source: 'MIGRATED_ROSTER',
      sourceResultId: null,
      members: [{ participantId: 'old' }],
    });
    expect(db.prepare('SELECT source_result_id FROM filed_team_entries ORDER BY participant_id').pluck().all()).toEqual(
      ['first', 'original'],
    );
    expect(new SqliteFiledTeamEntries(db).findByEventId('another-event').size).toBe(0);
  } finally {
    db.close();
  }
});

it('captures the complete roster at the first result, including the unscored member and the original over-capacity list', () => {
  const db = migratedDatabase();
  try {
    db.pragma('foreign_keys=ON');
    seedChampionship(db, { id: 'meet', name: 'Office', date: '2026-12-02', venue: 'Archive' });
    seedEvent(db, { id: 'event', championship_id: 'meet', name: 'Teams', event_type: 'BP60', round: 'Qualification' });
    const add = (id: string, team: string) =>
      seedParticipant(db, { id, event_id: 'event', player_name: id, team_id: team, gender: 'F', nation_code: 'JPN' });
    for (const id of ['a', 'b', 'c', 'd']) add(id, 'first');
    add('next', 'second');
    const file = db.prepare(
      "INSERT OR REPLACE INTO results (id,event_id,participant_id,player_name,relay_number,total_score,shots_detail) VALUES (?,'event',?,'Athlete',1,10,'[10]')",
    );
    file.run('1', 'a');
    db.prepare("UPDATE participants SET team_id='second' WHERE id='b'").run();
    db.prepare("DELETE FROM participants WHERE id='c'").run();
    add('late', 'first');
    file.run('2', 'next');
    file.run('3', 'late');
    file.run('replacement', 'a');
    const [first, second] = new SqliteFiledTeamEntries(db).compositions('event');
    expect(first).toMatchObject({ teamId: 'first', revision: 1, sourceResultId: '1', source: 'FIRST_TEAM_RESULT' });
    expect(first!.members.map((m) => m.participantId)).toEqual(['a', 'b', 'c', 'd']);
    expect(second!.members.map((m) => m.participantId)).toEqual(['next']);
  } finally {
    db.close();
  }
});
