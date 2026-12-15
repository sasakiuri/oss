// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

import type { IProfileReviewCaseClosures } from '../application/ProfilePublicationReview';

export class SqliteProfileReviewCaseClosures implements IProfileReviewCaseClosures {
  constructor(private readonly db: Database.Database) {}

  latestClosure(caseId: string): { id: string; kind: string } | undefined {
    return this.db
      .prepare(
        `
      SELECT id,entry_type AS kind FROM target_examination_entries
      WHERE case_id=? AND entry_type IN ('CLOSED','REOPENED','VOID') ORDER BY rowid DESC LIMIT 1`,
      )
      .get(caseId) as { id: string; kind: string } | undefined;
  }
}
