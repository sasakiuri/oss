// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

import type { FinalPlacingReturnPaper } from '@/shared/ipc/contracts/finalPlacementReview.contract';

import type { PlacingReturnBranch } from '../domain/FinalPlacingReturn';
import type { IFinalPlacingReturnRepository } from '../domain/IFinalPlacingReturnRepository';

const branchColumns =
  'id, file_id AS fileId, scoring_revision AS scoringRevision, recorded_by AS recordedBy, recorded_at AS recordedAt';

export class SqliteFinalPlacingReturnRepository implements IFinalPlacingReturnRepository {
  constructor(private readonly db: Database.Database) {}

  write<T>(work: () => T): T {
    return this.db.transaction(work).immediate();
  }

  branches(eventId: string): PlacingReturnBranch[] {
    return this.db
      .prepare(`SELECT ${branchColumns} FROM final_placing_return_branches WHERE event_id = ? ORDER BY recorded_at, id`)
      .all(eventId) as PlacingReturnBranch[];
  }

  branch(id: string, eventId: string): PlacingReturnBranch | undefined {
    return this.db
      .prepare(`SELECT ${branchColumns} FROM final_placing_return_branches WHERE id = ? AND event_id = ?`)
      .get(id, eventId) as PlacingReturnBranch | undefined;
  }

  branchByReceipt(eventId: string, receiptId: string): PlacingReturnBranch | undefined {
    return this.db
      .prepare(`SELECT ${branchColumns} FROM final_placing_return_branches WHERE event_id = ? AND receipt_id = ?`)
      .get(eventId, receiptId) as PlacingReturnBranch | undefined;
  }

  add(branch: PlacingReturnBranch & { readonly eventId: string; readonly receiptId: string }): void {
    this.db
      .prepare(
        `INSERT INTO final_placing_return_branches(id, event_id, file_id, receipt_id, scoring_revision, recorded_by, recorded_at)
        VALUES (@id, @eventId, @fileId, @receipt, @scoringRevision, @recordedBy, @recordedAt)`,
      )
      .run({
        id: branch.id,
        eventId: branch.eventId,
        fileId: branch.fileId,
        receipt: branch.receiptId,
        scoringRevision: branch.scoringRevision,
        recordedBy: branch.recordedBy,
        recordedAt: branch.recordedAt,
      });
  }

  ruleEditionMatches(eventId: string, rulePack: FinalPlacingReturnPaper['rulePack']): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM events WHERE id = ? AND rule_pack_id = ? AND rule_pack_schema_version = ? AND rule_pack_fingerprint_sha256 = ?`,
        )
        .get(eventId, rulePack.id, rulePack.schemaVersion, rulePack.fingerprint.value),
    );
  }

  filedResult(resultId: string, eventId: string, participantId: string, sourceCompetitionId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          'SELECT 1 FROM final_results WHERE id = ? AND event_id = ? AND participant_id = ? AND source_competition_id = ?',
        )
        .get(resultId, eventId, participantId, sourceCompetitionId),
    );
  }
}
