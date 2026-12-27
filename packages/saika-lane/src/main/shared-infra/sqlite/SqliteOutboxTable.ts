// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

type OutboxTable =
  | { name: 'competition_shoot_off_shot_outbox'; key: 'shot_id' }
  | { name: 'qualification_recovery_shot_outbox'; key: 'shot_id' }
  | { name: 'shot_observation_evidence_outbox'; key: 'evidence_id' };

interface PayloadRow {
  payload_json: string;
}

/** The three outboxes share their key lookups, pending reads and publication marks. */
export class SqliteOutboxTable {
  private stmtHas?: Database.Statement<[string]>;
  private stmtPending?: Database.Statement<[number], PayloadRow>;
  private stmtPublish?: Database.Statement<[string, string]>;

  constructor(
    private readonly db: Database.Database,
    private readonly table: OutboxTable,
  ) {}

  /** A shot still belongs to this outbox after publication. */
  has(key: string): boolean {
    this.stmtHas ??= this.db.prepare(`SELECT 1 FROM ${this.table.name} WHERE ${this.table.key} = ?`);
    return this.stmtHas.get(key) !== undefined;
  }

  /** Append order is stable even if the system clock moves backwards between shots. */
  pendingPayloads(limit: number): string[] {
    this.stmtPending ??= this.db.prepare(
      `SELECT payload_json FROM ${this.table.name}
       WHERE published_at IS NULL ORDER BY rowid LIMIT ?`,
    );
    return this.stmtPending.all(limit).map((row) => row.payload_json);
  }

  /** Records the first publication time; later marks leave it unchanged. */
  markPublished(key: string, publishedAt: Date): void {
    this.stmtPublish ??= this.db.prepare(
      `UPDATE ${this.table.name}
       SET published_at = COALESCE(published_at, ?) WHERE ${this.table.key} = ?`,
    );
    this.stmtPublish.run(publishedAt.toISOString(), key);
  }
}
