import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { verifyEvidenceFileContent } from '@/main/infrastructure/database/EvidenceFileContents';
import type { FinalResultsSnapshot } from '@/main/modules/results';
import {
  FinalPlacingReturnPaperSchema,
  type FiledPlacingReturn,
  type FinalPlacingReturnPaper,
} from '@/shared/ipc/contracts/finalPlacementReview.contract';

type BranchRow = Pick<FiledPlacingReturn, 'id' | 'fileId' | 'scoringRevision' | 'recordedBy' | 'recordedAt'>;
const branchColumns =
  'id, file_id AS fileId, scoring_revision AS scoringRevision, recorded_by AS recordedBy, recorded_at AS recordedAt';
const scopedAttachments = `FROM evidence_files f
  JOIN target_examination_evidence e ON e.id = f.evidence_id
  JOIN target_examination_scope_links s ON s.case_id = e.case_id AND s.scope_type = 'EVENT'
  WHERE s.scope_id = ? AND json_extract(f.snapshot_json, '$.caseId') = e.case_id
    AND json_extract(f.snapshot_json, '$.evidenceId') = e.id
    AND (e.content_hash_sha256 IS NULL OR e.content_hash_sha256 = json_extract(f.snapshot_json, '$.sha256'))`;

export class SqliteFinalPlacingReturns {
  constructor(private readonly db: Database.Database) {}

  list(eventId: string) {
    const attachments = this.db
      .prepare(
        `SELECT f.id, json_extract(f.snapshot_json, '$.fileName') AS fileName ${scopedAttachments} ORDER BY fileName, f.id`,
      )
      .all(eventId) as { id: string; fileName: string }[];
    const rows = this.db
      .prepare(`SELECT ${branchColumns} FROM final_placing_return_branches WHERE event_id = ? ORDER BY recorded_at, id`)
      .all(eventId) as BranchRow[];
    return { attachments, branches: rows.map((row) => ({ ...row, ...this.original(eventId, row.fileId) })) };
  }

  file(
    input: { eventId: string; fileId: string; scoringRevision: string; officialName: string },
    snapshot: FinalResultsSnapshot,
  ): FiledPlacingReturn {
    return this.db
      .transaction(() => {
        const original = this.original(input.eventId, input.fileId);
        const prior = this.db
          .prepare(`SELECT ${branchColumns} FROM final_placing_return_branches WHERE event_id = ? AND receipt_id = ?`)
          .get(input.eventId, original.paper.receiptId) as BranchRow | undefined;
        if (prior) {
          if (prior.fileId !== input.fileId || prior.scoringRevision !== input.scoringRevision) {
            throw new Error('Supplementary return receipt already filed with another original or scoring revision');
          }
          return { ...prior, ...original };
        }
        if (input.scoringRevision !== snapshot.scoringRevision)
          throw new Error('Final scoring changed; reload before filing');
        this.checkParents(original.paper, snapshot);
        const branch = {
          id: randomUUID(),
          fileId: input.fileId,
          scoringRevision: input.scoringRevision,
          recordedBy: input.officialName,
          recordedAt: new Date().toISOString(),
        };
        this.db
          .prepare(
            `INSERT INTO final_placing_return_branches(id, event_id, file_id, receipt_id, scoring_revision, recorded_by, recorded_at)
        VALUES (@id, @eventId, @fileId, @receipt, @scoringRevision, @recordedBy, @recordedAt)`,
          )
          .run({ ...branch, eventId: input.eventId, receipt: original.paper.receiptId });
        return { ...branch, ...original };
      })
      .immediate();
  }

  forReview(id: string, snapshot: FinalResultsSnapshot): FinalPlacingReturnPaper | null {
    const branch = this.db
      .prepare(`SELECT ${branchColumns} FROM final_placing_return_branches WHERE id = ? AND event_id = ?`)
      .get(id, snapshot.eventId) as BranchRow | undefined;
    if (!branch) return null;
    if (branch.scoringRevision !== snapshot.scoringRevision)
      throw new Error('Supplementary return refers to a different scoring revision');
    const { paper } = this.original(snapshot.eventId, branch.fileId);
    this.checkParents(paper, snapshot);
    return paper;
  }

  private original(eventId: string, fileId: string) {
    const record = this.db
      .prepare(
        `SELECT json_extract(f.snapshot_json,'$.sha256') AS sha256,
      json_extract(f.snapshot_json,'$.sizeBytes') AS size, json_extract(f.snapshot_json,'$.fileName') AS fileName ${scopedAttachments} AND f.id = ?`,
      )
      .get(eventId, fileId) as { sha256: string; size: number; fileName: string } | undefined;
    if (!record) throw new Error('Supplementary return must be attached to this event');
    const stored = this.db.prepare('SELECT content FROM evidence_file_contents WHERE sha256 = ?').get(record.sha256) as
      { content: Buffer } | undefined;
    if (!stored) throw new Error('Supplementary return original is missing');
    verifyEvidenceFileContent(stored.content, record.sha256, record.size);
    const paper = FinalPlacingReturnPaperSchema.parse(parseWireJson(stored.content));
    return { sha256: record.sha256, fileName: record.fileName, paper };
  }

  private checkParents(paper: FinalPlacingReturnPaper, snapshot: FinalResultsSnapshot) {
    if (paper.eventId !== snapshot.eventId) throw new Error('Supplementary return event does not match');
    const rule = this.db
      .prepare(
        `SELECT 1 FROM events WHERE id = ? AND rule_pack_id = ? AND rule_pack_schema_version = ? AND rule_pack_fingerprint_sha256 = ?`,
      )
      .get(snapshot.eventId, paper.rulePack.id, paper.rulePack.schemaVersion, paper.rulePack.fingerprint.value);
    if (!rule) throw new Error('Supplementary return rule edition does not match the filed event');
    const source = this.db.prepare(
      'SELECT 1 FROM final_results WHERE id = ? AND event_id = ? AND participant_id = ? AND source_competition_id = ?',
    );
    const results = new Map(snapshot.results.map((result) => [result.id, result]));
    const originalRanks = new Set<number>();
    const returnedRanks = new Set(paper.rows.map((row) => row.rank));
    for (const row of paper.rows) {
      const result = results.get(row.resultId);
      if (
        !result ||
        !source.get(row.resultId, paper.eventId, row.participantId, paper.sourceCompetitionId) ||
        result.participantId !== row.participantId ||
        result.classificationCode !== null ||
        result.status === 'in_progress' ||
        result.totalScore !== row.ordinaryTotal ||
        row.ordinaryTotal !== paper.rows[0]?.ordinaryTotal
      ) {
        throw new Error('Supplementary return requires matching finished records with equal ordinary totals');
      }
      originalRanks.add(result.rank);
    }
    if (
      originalRanks.size !== paper.rows.length ||
      returnedRanks.size !== originalRanks.size ||
      [...originalRanks].some((rank) => !returnedRanks.has(rank))
    ) {
      throw new Error('Supplementary return must preserve the set of places for the tied participants');
    }
  }
}
