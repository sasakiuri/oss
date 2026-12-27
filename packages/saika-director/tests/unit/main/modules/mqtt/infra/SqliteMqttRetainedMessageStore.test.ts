import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { SqliteMqttRetainedMessageStore } from '@/main/modules/mqtt/infra/SqliteMqttRetainedMessageStore';

import { migratedDatabase } from '../../../../../helpers/database';

describe('SqliteMqttRetainedMessageStore', () => {
  let database: Database.Database;
  let store: SqliteMqttRetainedMessageStore;

  beforeEach(() => {
    database = migratedDatabase();
    store = new SqliteMqttRetainedMessageStore(database);
  });

  afterEach(() => database.close());

  it('persists and replaces retained messages', () => {
    store.apply({ topic: 'saika/test', payload: Buffer.from('first'), qos: 0, retain: true });
    store.apply({ topic: 'saika/test', payload: Buffer.from('second'), qos: 1, retain: true });

    expect(store.loadAll()).toEqual([{ topic: 'saika/test', payload: Buffer.from('second'), qos: 1 }]);
  });

  it('deletes a retained message when an empty retained payload is published', () => {
    store.apply({ topic: 'saika/test', payload: Buffer.from('value'), qos: 1, retain: true });

    store.apply({ topic: 'saika/test', payload: Buffer.alloc(0), qos: 1, retain: true });

    expect(store.loadAll()).toEqual([]);
  });

  it('ignores messages that are not retained', () => {
    store.apply({ topic: 'saika/test', payload: Buffer.from('value'), qos: 1, retain: false });

    expect(store.loadAll()).toEqual([]);
  });

  it('keeps the previous retained value when a replacement is too large', () => {
    const message = { topic: 'saika/test', payload: Buffer.from('verified'), qos: 1, retain: true } as const;
    store.apply(message);
    const oversized = { ...message, payload: Buffer.alloc(4 * 1024 * 1024 + 1) };
    expect(() => store.apply(oversized)).toThrow(/retained MQTT/i);
    expect(() => store.apply({ ...oversized, retain: false })).not.toThrow();
    expect(store.loadAll()).toEqual([{ topic: message.topic, payload: message.payload, qos: message.qos }]);
  });

  it('checks the size and storage type of existing rows before restoring payloads', () => {
    database
      .prepare('INSERT INTO mqtt_retained_messages(topic, payload, qos) VALUES (?, zeroblob(?), 1)')
      .run('saika/test', 4 * 1024 * 1024 + 1);
    expect(() => store.loadAll()).toThrow(/retained MQTT/i);
    database.prepare("UPDATE mqtt_retained_messages SET payload = 'not a blob'").run();
    expect(() => store.loadAll()).toThrow(/retained MQTT/i);
    database.prepare('UPDATE mqtt_retained_messages SET payload = zeroblob(1), qos = 1.5').run();
    expect(() => store.loadAll()).toThrow(/retained MQTT/i);
    expect(database.prepare('SELECT count(*) AS records FROM mqtt_retained_messages').get()).toEqual({ records: 1 });
  });
});
