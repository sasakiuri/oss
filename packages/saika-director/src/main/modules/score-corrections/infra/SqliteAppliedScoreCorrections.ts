// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { ResultScope } from '@/shared/ipc/contracts';

import type { AppliedScoreCorrection, IAppliedScoreCorrections } from '../domain/ScoreCorrection';

export class SqliteAppliedScoreCorrections implements IAppliedScoreCorrections {
  constructor(private readonly db: Database.Database) {}

  applicationsFor(
    eventId: string,
    participantId: string,
    scope: ResultScope,
    resultIds: readonly string[],
  ): AppliedScoreCorrection[] {
    return this.db
      .prepare<[string, string, string, string], Omit<AppliedScoreCorrection, 'withdrawn'> & { withdrawn: number }>(
        `
    SELECT c.id AS applicationId,c.snapshot_json->>'$.request.caseId' AS caseId,c.snapshot_json->>'$.request.decisionId' AS decisionId,
      c.snapshot_json->>'$.recordedAt' AS recordedAt,w.application_id IS NOT NULL AS withdrawn
    FROM score_corrections c LEFT JOIN score_correction_withdrawals w ON w.application_id=c.id
    WHERE c.event_id=? AND c.participant_id=? AND c.result_scope=?
      AND c.snapshot_json->>'$.request.resultId' IN (SELECT value FROM json_each(?)) ORDER BY c.rowid`,
      )
      .all(eventId, participantId, scope, JSON.stringify(resultIds))
      .map((c) => ({ ...c, withdrawn: !!c.withdrawn }));
  }
}
