// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import { selectGroupedBy } from '@/main/infrastructure/database/selectGroupedBy';
import type { IRecordClaimRepository } from '../domain/IRecordClaimRepository';
import type { RecordClaim, RecordClaimEntry } from '../domain/ResultsBookModels';
import type { RecordCode, RecordResultBasis } from '../domain/ResultsBookPolicy';

interface ClaimRow {
  id: string;
  championship_id: string;
  source_json: string;
  record_code: RecordCode;
  result_basis: RecordResultBasis;
  benchmark_score_x10: number;
  rule_reference: string;
  claimed_by: string;
  achieved_at: string;
  created_at: string;
}
interface ClaimEntryRow {
  id: string;
  claim_id: string;
  entry_type: RecordClaimEntry['type'];
  statement: string;
  official_name: string;
  appointment_id: string | null;
  reference: string | null;
  recorded_at: string;
}

export class SqliteRecordClaimRepository implements IRecordClaimRepository {
  constructor(private readonly db: Database.Database) {}

  appendRecordClaim(claim: RecordClaim): void {
    this.db
      .prepare(
        `INSERT INTO record_claims (
      id, championship_id, event_id, result_id, result_scope, source_json, record_code, result_basis,
      benchmark_score_x10, rule_reference, claimed_by, achieved_at, created_at
    ) VALUES (
      @id, @championshipId, @eventId, @resultId, @resultScope, @sourceJson, @code, @resultBasis,
      @benchmarkScoreX10, @ruleReference, @claimedBy, @achievedAt, @createdAt
    )`,
      )
      .run({
        id: claim.id,
        championshipId: claim.championshipId,
        eventId: claim.source.eventId,
        resultId: claim.source.resultId,
        resultScope: claim.source.resultScope,
        sourceJson: JSON.stringify(claim.source),
        code: claim.code,
        resultBasis: claim.resultBasis,
        benchmarkScoreX10: claim.benchmarkScoreX10,
        ruleReference: claim.ruleReference,
        claimedBy: claim.claimedBy,
        achievedAt: claim.achievedAt.toISOString(),
        createdAt: claim.createdAt.toISOString(),
      });
  }

  appendRecordClaimEntry(entry: RecordClaimEntry): void {
    this.db
      .prepare(
        `INSERT INTO record_claim_entries (
      id, claim_id, entry_type, statement, official_name, appointment_id, reference, recorded_at
    ) VALUES (
      @id, @claimId, @type, @statement, @officialName, @appointmentId, @reference, @recordedAt
    )`,
      )
      .run({ ...entry, recordedAt: entry.recordedAt.toISOString() });
  }

  findRecordClaims(championshipId: string): RecordClaim[] {
    return (
      this.db
        .prepare('SELECT * FROM record_claims WHERE championship_id = ? ORDER BY achieved_at, rowid')
        .all(championshipId) as ClaimRow[]
    ).map(toClaim);
  }

  findRecordClaimById(claimId: string): RecordClaim | null {
    const row = this.db.prepare('SELECT * FROM record_claims WHERE id = ?').get(claimId) as ClaimRow | undefined;
    return row ? toClaim(row) : null;
  }

  findRecordClaimEntries(claimIds: readonly string[]): Map<string, RecordClaimEntry[]> {
    return selectGroupedBy(
      this.db,
      claimIds,
      (placeholders) =>
        // A later withdrawal still supersedes verification if the office clock moved back.
        `SELECT * FROM record_claim_entries WHERE claim_id IN (${placeholders}) ORDER BY rowid`,
      (row: ClaimEntryRow) => row.claim_id,
      toClaimEntry,
    );
  }
}

function toClaim(row: ClaimRow): RecordClaim {
  return {
    id: row.id,
    championshipId: row.championship_id,
    source: JSON.parse(row.source_json) as RecordClaim['source'],
    code: row.record_code,
    resultBasis: row.result_basis,
    benchmarkScoreX10: row.benchmark_score_x10,
    ruleReference: row.rule_reference,
    claimedBy: row.claimed_by,
    achievedAt: new Date(row.achieved_at),
    createdAt: new Date(row.created_at),
  };
}

function toClaimEntry(row: ClaimEntryRow): RecordClaimEntry {
  return {
    id: row.id,
    claimId: row.claim_id,
    type: row.entry_type,
    statement: row.statement,
    officialName: row.official_name,
    appointmentId: row.appointment_id,
    reference: row.reference,
    recordedAt: new Date(row.recorded_at),
  };
}
