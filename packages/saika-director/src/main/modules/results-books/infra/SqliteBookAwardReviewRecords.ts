// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import type { IParticipantRosterRequests } from '@/main/modules/adjudication-cases';
import type { IAppliedScoreCorrections } from '@/main/modules/score-corrections';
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

/** The edition records an award review compares; its score corrections and roster requests come from their owners. */
export class SqliteBookAwardReviewRecords implements IBookAwardReviewRecords {
  constructor(
    private readonly db: Database.Database,
    private readonly scoreCorrections: IAppliedScoreCorrections,
    private readonly rosters: IParticipantRosterRequests,
  ) {}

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
    return this.scoreCorrections.applicationsFor(original.eventId, original.participantId, original.scope, resultIds);
  }

  rosterRequests(original: AwardReviewRow): BookAwardReview['rosterRequests'] {
    return this.rosters.touching(original.eventId, original.participantId, original.subjectKind);
  }
}
