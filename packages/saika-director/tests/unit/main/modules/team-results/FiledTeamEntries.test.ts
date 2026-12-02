// SPDX-License-Identifier: MIT
import { expect, it } from 'vitest';
import { allMigrations } from '@/main/infrastructure/database/migrations';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';
import { SqliteFiledTeamEntries } from '@/main/modules/team-results';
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
    expect(db.prepare('SELECT source_result_id FROM filed_team_entries ORDER BY participant_id').pluck().all()).toEqual(
      ['first', 'original'],
    );
    expect(new SqliteFiledTeamEntries(db).findByEventId('another-event').size).toBe(0);
  } finally {
    db.close();
  }
});
