// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { SqliteChampionshipRecordReader } from '@/main/modules/championship/infra/SqliteChampionshipRecordReader';

import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';

describe('SqliteChampionshipRecordReader', () => {
  it('reads current participant details after a miss, an update and a rollback', () => {
    const database = migratedDatabase();
    try {
      seedChampionship(database, { id: 'championship', name: 'Spring meeting', date: '2026-09-01', venue: 'Range' });
      seedEvent(database, {
        id: 'event',
        championship_id: 'championship',
        name: 'Air Rifle',
        event_type: 'AR60',
        round: 'Qualification',
      });
      const reader = new SqliteChampionshipRecordReader(database);
      expect(reader.participant('a')).toBeUndefined();
      seedParticipant(database, { id: 'a', event_id: 'event', player_name: 'Aya', affiliation: 'North' });
      expect(reader.participant('a')).toMatchObject({ playerName: 'Aya', affiliation: 'North' });
      database.exec('BEGIN');
      database.prepare('UPDATE participants SET affiliation = ? WHERE id = ?').run('South', 'a');
      expect(reader.participant('a')?.affiliation).toBe('South');
      database.exec('ROLLBACK');
      expect(reader.participant('missing')).toBeUndefined();
      expect(reader.participant('a')?.affiliation).toBe('North');
    } finally {
      database.close();
    }
  });

  it('reads one event as stored, the same record the championship lists', () => {
    const database = migratedDatabase();
    seedChampionship(database, { id: 'championship', name: 'Spring meeting', date: '2026-09-01', venue: 'Range' });
    seedEvent(database, {
      id: 'event-b',
      championship_id: 'championship',
      name: '10m Air Rifle Women',
      event_type: 'AR60',
      round: 'Qualification',
      sort_order: 2,
    });
    seedEvent(database, {
      id: 'event-a',
      championship_id: 'championship',
      name: 'Beam',
      event_type: 'BR60S',
      round: 'Qualification',
      sort_order: 1,
    });
    const reader = new SqliteChampionshipRecordReader(database);

    expect(reader.event('event-b')).toEqual(reader.events('championship').find((event) => event.id === 'event-b'));
    expect(reader.event('event-b')).toMatchObject({ name: '10m Air Rifle Women', eventType: 'AR60', sortOrder: 2 });
    expect(reader.event('missing')).toBeUndefined();
    database.close();
  });
});
