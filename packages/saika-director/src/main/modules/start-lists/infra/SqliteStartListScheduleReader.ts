// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { IStartListScheduleReader } from '../domain/IStartListRepository';

export class SqliteStartListScheduleReader implements IStartListScheduleReader {
  constructor(private readonly db: Database.Database) {}

  latestScheduledStart(eventId: string): string | undefined {
    const row = this.db
      .prepare(
        `SELECT scheduled_start_at FROM start_list_versions WHERE event_id = ?
         ORDER BY version_number DESC, rowid DESC LIMIT 1`,
      )
      .get(eventId) as { scheduled_start_at: string } | undefined;
    return row?.scheduled_start_at;
  }
}
