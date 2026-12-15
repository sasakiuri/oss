import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';

import { appendKeyedEvent, type KeyedEventRow } from '@/main/infrastructure/database/appendKeyedEvent';

const event: KeyedEventRow = {
  id: '11111111-1111-4111-8111-111111111111',
  eventKey: 'settlement-result:command-1',
  parentId: '22222222-2222-4222-8222-222222222222',
  type: 'SETTLEMENT_ERROR',
  payloadJson: JSON.stringify({ error: 'broker unavailable' }),
  occurredAt: '2026-09-04T01:16:00.000Z',
  recordedAt: '2026-09-04T01:16:00.000Z',
};

describe('appendKeyedEvent', () => {
  it('stores an event once per key and refuses the key for other evidence', () => {
    const database = new Database(':memory:');
    try {
      database.exec(`CREATE TABLE events (
        id TEXT PRIMARY KEY, event_key TEXT NOT NULL UNIQUE, settlement_id TEXT NOT NULL, event_type TEXT NOT NULL,
        payload_json TEXT NOT NULL, occurred_at TEXT NOT NULL, recorded_at TEXT NOT NULL
      )`);
      const append = (value: KeyedEventRow) => appendKeyedEvent(database, 'events', 'settlement_id', value, 'reused');

      append(event);
      append({ ...event, id: '33333333-3333-4333-8333-333333333333', recordedAt: '2026-09-04T01:17:00.000Z' });

      expect(database.prepare('SELECT COUNT(*) AS count FROM events').get()).toEqual({ count: 1 });
      expect(() => append({ ...event, payloadJson: JSON.stringify({ error: 'other' }) })).toThrow('reused');
      expect(() => append({ ...event, occurredAt: '2026-09-04T01:18:00.000Z' })).toThrow('reused');
      expect(() => append({ ...event, parentId: '44444444-4444-4444-8444-444444444444' })).toThrow('reused');
      expect(() => append({ ...event, type: 'SETTLEMENT_RESULT' })).toThrow('reused');
    } finally {
      database.close();
    }
  });
});
