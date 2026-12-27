import type Database from 'better-sqlite3';

import { checkRetainedSize, checkRetainedTotals, retainedLimits } from './RetainedMessageBudget';

export interface RetainedMqttMessage {
  topic: string;
  payload: Buffer;
  qos: 0 | 1 | 2;
}

export interface MqttRetainedMessageStore {
  loadAll(): RetainedMqttMessage[];
  /** The broker admits changes against its current topic and byte totals before calling the store. */
  apply(message: RetainedMqttMessage & { retain: boolean }): void;
}

export class SqliteMqttRetainedMessageStore implements MqttRetainedMessageStore {
  constructor(private readonly db: Database.Database) {}

  loadAll(): RetainedMqttMessage[] {
    // Inspect lengths in SQLite before materialising any payloads in Node. Read the
    // rows in the same snapshot so the check cannot race another database writer.
    return this.db.transaction(() => {
      const usage = this.db
        .prepare(
          `
          SELECT count(*) AS topics, total(octet_length(topic) + octet_length(payload)) AS bytes,
            count(*) FILTER (WHERE typeof(topic) <> 'text' OR typeof(payload) <> 'blob'
              OR typeof(qos) <> 'integer' OR qos NOT BETWEEN 0 AND 2
              OR octet_length(topic) NOT BETWEEN 1 AND ?
              OR octet_length(payload) NOT BETWEEN 1 AND ?) AS invalid
          FROM (SELECT topic, payload, qos FROM mqtt_retained_messages LIMIT ?)`,
        )
        .get(retainedLimits.topicBytes, retainedLimits.payloadBytes, retainedLimits.topics + 1) as {
        topics: number;
        bytes: number;
        invalid: number;
      };
      if (usage.invalid) throw new Error('Invalid retained MQTT message in the broker cache.');
      checkRetainedTotals(usage.topics, usage.bytes);
      return this.db
        .prepare('SELECT topic, payload, qos FROM mqtt_retained_messages ORDER BY topic')
        .all() as RetainedMqttMessage[];
    })();
  }

  apply(message: RetainedMqttMessage & { retain: boolean }): void {
    if (!message.retain) return;
    checkRetainedSize(Buffer.byteLength(message.topic), message.payload.length);
    if (message.payload.length === 0) {
      this.db.prepare('DELETE FROM mqtt_retained_messages WHERE topic = ?').run(message.topic);
      return;
    }

    this.db
      .prepare(
        `INSERT INTO mqtt_retained_messages (topic, payload, qos, updated_at)
         VALUES (?, ?, ?, datetime('now'))
         ON CONFLICT(topic) DO UPDATE SET
           payload = excluded.payload,
           qos = excluded.qos,
           updated_at = excluded.updated_at`,
      )
      .run(message.topic, message.payload, message.qos);
  }
}
