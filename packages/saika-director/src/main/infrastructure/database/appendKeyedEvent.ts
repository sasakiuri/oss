import type Database from 'better-sqlite3';

/** An event row of an append-only event table keyed by `event_key`. */
export interface KeyedEventRow {
  readonly id: string;
  readonly eventKey: string;
  readonly parentId: string;
  readonly type: string;
  readonly payloadJson: string;
  readonly occurredAt: string;
  readonly recordedAt: string;
}

/**
 * Inserts the event once per key. Appending a key again with the same parent, type, payload and occurrence time
 * changes nothing; any other reuse of the key throws `reusedMessage`.
 */
export function appendKeyedEvent(
  db: Database.Database,
  table: string,
  parentColumn: string,
  event: KeyedEventRow,
  reusedMessage: string,
): void {
  const result = db
    .prepare(
      `INSERT OR IGNORE INTO ${table} (
         id, event_key, ${parentColumn}, event_type, payload_json, occurred_at, recorded_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(event.id, event.eventKey, event.parentId, event.type, event.payloadJson, event.occurredAt, event.recordedAt);
  if (result.changes > 0) return;

  const existing = db
    .prepare(
      `SELECT ${parentColumn} AS parent_id, event_type, payload_json, occurred_at FROM ${table} WHERE event_key = ?`,
    )
    .get(event.eventKey) as
    { parent_id: string; event_type: string; payload_json: string; occurred_at: string } | undefined;
  if (
    !existing ||
    existing.parent_id !== event.parentId ||
    existing.event_type !== event.type ||
    existing.payload_json !== event.payloadJson ||
    existing.occurred_at !== event.occurredAt
  ) {
    throw new Error(reusedMessage);
  }
}
