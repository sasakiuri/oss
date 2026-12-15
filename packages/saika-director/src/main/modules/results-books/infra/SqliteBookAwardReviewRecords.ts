// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';
import type { BookAwardRecord } from '@/shared/ipc/contracts';
import type { BookAwardReview } from '@/shared/ipc/contracts/bookAwardReview.schema';

import type { AwardReviewRow, IBookAwardReviewRecords, StoredAwardReviewRow } from '../domain/BookAwardReview';

type Edition = BookAwardReview['originalEdition'];

const resultRows = `SELECT e.value->>'$.eventId' AS eventId,e.value->>'$.scope' AS scope,
      e.value->>'$.snapshotRevision' AS snapshotRevision,r.value->>'$.participantId' AS participantId,
      r.value->>'$.resultId' AS resultId,r.value->>'$.subjectKind' AS subjectKind,r.value->>'$.name' AS name,
      r.value->>'$.rank' AS rank,r.value->>'$.totalScore' AS totalScore,r.value->>'$.classificationCode' AS classificationCode,
      r.value->>'$.entryStatus' AS entryStatus,r.value AS contents
    FROM results_book_versions v,json_each(v.content_json,'$.finalResults') e,json_each(e.value,'$.results') r
    WHERE v.id=?`;

export class SqliteBookAwardReviewRecords implements IBookAwardReviewRecords {
  constructor(private readonly db: Database.Database) {}

  read<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  edition(championshipId: string, bookId: string): Edition | undefined {
    const row = this.db
      .prepare<[string, string], Omit<Edition, 'certified'> & { certified: number }>(
        `
    SELECT b.id AS bookId,b.version_number AS version,b.source_hash AS sourceHash,
      f.book_id IS NOT NULL AS certified
    FROM results_book_versions b LEFT JOIN results_book_finalizations f ON f.book_id=b.id AND f.source_hash=b.source_hash
    WHERE b.championship_id=? AND b.id=?`,
      )
      .get(championshipId, bookId);
    return row && { ...row, certified: !!row.certified };
  }

  presentation(bookId: string, presentationId: string): BookAwardRecord | undefined {
    const row = this.db
      .prepare<[string, string], { record: string }>(
        'SELECT record_json AS record FROM results_book_awards WHERE book_id=? AND id=?',
      )
      .get(bookId, presentationId);
    return row && JSON.parse(row.record);
  }

  results(bookId: string, resultId: string): StoredAwardReviewRow[] {
    return this.db
      .prepare<[string, string], StoredAwardReviewRow>(resultRows + " AND r.value->>'$.resultId'=?")
      .all(bookId, resultId);
  }

  matchingResults(bookId: string, original: AwardReviewRow): StoredAwardReviewRow[] {
    return this.db
      .prepare<[string, string, string, string, string], StoredAwardReviewRow>(
        resultRows +
          `
    AND e.value->>'$.eventId'=? AND e.value->>'$.scope'=? AND r.value->>'$.participantId'=? AND r.value->>'$.subjectKind'=?
    ORDER BY resultId`,
      )
      .all(bookId, original.eventId, original.scope, original.participantId, original.subjectKind);
  }

  corrections(original: AwardReviewRow, resultIds: readonly string[]): BookAwardReview['corrections'] {
    return this.db
      .prepare<
        [string, string, string, string],
        Omit<BookAwardReview['corrections'][number], 'withdrawn'> & { withdrawn: number }
      >(
        `
    SELECT c.id AS applicationId,c.snapshot_json->>'$.request.caseId' AS caseId,c.snapshot_json->>'$.request.decisionId' AS decisionId,
      c.snapshot_json->>'$.recordedAt' AS recordedAt,w.application_id IS NOT NULL AS withdrawn
    FROM score_corrections c LEFT JOIN score_correction_withdrawals w ON w.application_id=c.id
    WHERE c.event_id=? AND c.participant_id=? AND c.result_scope=?
      AND c.snapshot_json->>'$.request.resultId' IN (SELECT value FROM json_each(?)) ORDER BY c.rowid`,
      )
      .all(original.eventId, original.participantId, original.scope, JSON.stringify(resultIds))
      .map((c) => ({ ...c, withdrawn: !!c.withdrawn }));
  }

  rosterRequests(original: AwardReviewRow): BookAwardReview['rosterRequests'] {
    const requests = this.db
      .prepare<
        [string, string, string, string, string],
        Omit<BookAwardReview['rosterRequests'][number], 'previouslyListed' | 'proposed'> & {
          previouslyListed: number;
          proposed: number;
        }
      >(
        `
    SELECT t.case_id AS caseId,t.team_id AS teamId,t.base_revision AS rosterRevision,
      t.payload_json->>'$.request.expectedDigest' AS rosterDigest,t.payload_json->>'$.request.receivedAt' AS receivedAt,
      EXISTS(SELECT 1 FROM json_each(t.payload_json,'$.basis.filed') m WHERE m.value->>'$.participantId'=?) AS previouslyListed,
      EXISTS(SELECT 1 FROM json_each(t.payload_json,'$.basis.proposed') m WHERE m.value->>'$.participantId'=?) AS proposed
    FROM team_roster_requests t WHERE t.event_id=? AND (previouslyListed OR proposed OR (?='MIXED_TEAM' AND t.team_id=?)) ORDER BY t.rowid`,
      )
      .all(
        original.participantId,
        original.participantId,
        original.eventId,
        original.subjectKind,
        original.participantId,
      );
    return requests.map((r) => ({
      ...r,
      previouslyListed: !!r.previouslyListed,
      proposed: !!r.proposed,
    }));
  }
}
