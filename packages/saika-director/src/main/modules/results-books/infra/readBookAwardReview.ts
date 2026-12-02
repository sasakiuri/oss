// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';
import { createHash } from 'node:crypto';
import type { BookAwardRecord } from '@/shared/ipc/contracts';
import type { BookAwardReview, BookAwardReviewInput } from '@/shared/ipc/contracts/bookAwardReview.schema';

type Row = BookAwardReview['revised'][number];
type StoredRow = Omit<Row, 'rowDigest'> & { contents: string };
function comparedRow({ contents, ...fields }: StoredRow): Row {
  return { ...fields, rowDigest: createHash('sha256').update(contents).digest('hex') };
}
type Edition = BookAwardReview['originalEdition'];

export function readBookAwardReview(db: Database.Database, input: BookAwardReviewInput): BookAwardReview {
  const { championshipId, bookId, revisedBookId, presentationId } = input;
  const edition = db.prepare<[string, string], Omit<Edition, 'certified'> & { certified: number }>(`
    SELECT b.id AS bookId,b.version_number AS version,b.source_hash AS sourceHash,
      f.book_id IS NOT NULL AS certified
    FROM results_book_versions b LEFT JOIN results_book_finalizations f ON f.book_id=b.id AND f.source_hash=b.source_hash
    WHERE b.championship_id=? AND b.id=?`);
  const first = edition.get(championshipId, bookId),
    later = edition.get(championshipId, revisedBookId);
  if (!first?.certified || !later || later.version <= first.version)
    throw new Error('Select a certified original and a later edition of the same championship');
  const originalEdition = { ...first, certified: true },
    revisedEdition = { ...later, certified: !!later.certified };
  const row = db
    .prepare<[string, string], { record: string }>(
      'SELECT record_json AS record FROM results_book_awards WHERE book_id=? AND id=?',
    )
    .get(bookId, presentationId);
  const presentation: BookAwardRecord | undefined = row && JSON.parse(row.record);
  if (presentation?.action.kind !== 'PRESENTED')
    throw new Error('Select a presentation recorded on the original edition');

  const sourceResultId = presentation.action.sourceResultId;
  const base = { presentationId, originalEdition, revisedEdition };
  const resultRows = `SELECT e.value->>'$.eventId' AS eventId,e.value->>'$.scope' AS scope,
      e.value->>'$.snapshotRevision' AS snapshotRevision,r.value->>'$.participantId' AS participantId,
      r.value->>'$.resultId' AS resultId,r.value->>'$.subjectKind' AS subjectKind,r.value->>'$.name' AS name,
      r.value->>'$.rank' AS rank,r.value->>'$.totalScore' AS totalScore,r.value->>'$.classificationCode' AS classificationCode,
      r.value->>'$.entryStatus' AS entryStatus,r.value AS contents
    FROM results_book_versions v,json_each(v.content_json,'$.finalResults') e,json_each(e.value,'$.results') r
    WHERE v.id=?`;
  const originalRows = sourceResultId
    ? db.prepare<[string, string], StoredRow>(resultRows + " AND r.value->>'$.resultId'=?").all(bookId, sourceResultId)
    : [];
  if (originalRows.length !== 1)
    return {
      ...base,
      state: 'ORIGINAL_RESULT_UNIDENTIFIED',
      original: null,
      revised: [],
      corrections: [],
      rosterRequests: [],
    };
  const original = comparedRow(originalRows[0]!);
  const revised = db
    .prepare<[string, string, string, string, string], StoredRow>(
      resultRows +
        `
    AND e.value->>'$.eventId'=? AND e.value->>'$.scope'=? AND r.value->>'$.participantId'=? AND r.value->>'$.subjectKind'=?
    ORDER BY resultId`,
    )
    .all(revisedBookId, original.eventId, original.scope, original.participantId, original.subjectKind)
    .map(comparedRow);
  const corrections = db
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
    .all(
      original.eventId,
      original.participantId,
      original.scope,
      JSON.stringify([original.resultId, ...revised.map((r) => r.resultId)]),
    )
    .map((c) => ({ ...c, withdrawn: !!c.withdrawn }));
  const requests = db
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
  const rosterRequests = requests.map((r) => ({
    ...r,
    previouslyListed: !!r.previouslyListed,
    proposed: !!r.proposed,
  }));
  return { ...base, state: compareRows(original, revised), original, revised, corrections, rosterRequests };
}

function compareRows(original: Row, revised: Row[]): BookAwardReview['state'] {
  if (!revised.length) return 'RESULT_MISSING';
  if (revised.length > 1) return 'RESULT_AMBIGUOUS';
  const next = revised[0]!;
  if (original.resultId !== next.resultId) return 'RESULT_REPLACED';
  if (original.rowDigest !== next.rowDigest) return 'RESULT_CHANGED';
  if (original.snapshotRevision !== next.snapshotRevision) return 'RESULT_SOURCE_CHANGED';
  return 'RESULT_UNCHANGED';
}
