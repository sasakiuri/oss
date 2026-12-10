import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';

import { ShotObservationEvidencePayloadSchema } from '@sasakiuri/saika-protocol/Shots';

import type {
  IShotObservationEvidenceJournal,
  PendingObservation,
  PendingObservationInput,
  ShotObservationEvidenceRecord,
} from '../domain/IShotObservationEvidenceJournal';

interface EvidenceRow {
  observed_at: string;
  payload_json: string;
}

export class SqliteShotObservationEvidenceJournal implements IShotObservationEvidenceJournal {
  constructor(private readonly db: Database.Database) {}

  preservePending(input: PendingObservationInput): void {
    const digest = createHash('sha256').update(input.bytes).digest('hex');
    this.db
      .prepare(
        `INSERT INTO pending_observation_originals
      (competition_id, lane_id, session_id, digest, reason, original, observed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (competition_id, lane_id, digest) DO NOTHING`,
      )
      .run(
        input.competitionId,
        input.laneId,
        input.sessionId,
        digest,
        input.reason,
        input.bytes,
        new Date().toISOString(),
      );
  }

  findPending(competitionId: string): PendingObservation[] {
    return this.db
      .prepare(
        `SELECT competition_id AS competitionId, lane_id AS laneId, session_id AS sessionId,
      digest, reason, observed_at AS observedAt, 'pending:' || lane_id || ':' || digest AS id
      FROM pending_observation_originals WHERE competition_id = ? ORDER BY observed_at, lane_id, digest`,
      )
      .all(competitionId) as PendingObservation[];
  }

  append(record: ShotObservationEvidenceRecord): void {
    this.db
      .prepare(
        `INSERT OR IGNORE INTO mqtt_shot_observation_evidence (
           evidence_id, observation_id, competition_id, lane_id, outcome,
           fired_at, received_at, observed_at, payload_json
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        record.evidence.evidenceId,
        record.evidence.observationId,
        record.evidence.competition?.competitionId ?? null,
        record.evidence.laneId,
        record.evidence.outcome,
        record.evidence.firedAt,
        record.evidence.receivedAt,
        record.observedAt.toISOString(),
        record.payloadJson,
      );
  }

  findByCompetition(competitionId: string): ShotObservationEvidenceRecord[] {
    const rows = this.db
      .prepare(
        `SELECT observed_at, payload_json FROM mqtt_shot_observation_evidence
         WHERE competition_id = ?
         ORDER BY observed_at, rowid`,
      )
      .all(competitionId) as EvidenceRow[];
    return rows.map((row) => ({
      evidence: ShotObservationEvidencePayloadSchema.parse(JSON.parse(row.payload_json)),
      observedAt: new Date(row.observed_at),
      payloadJson: row.payload_json,
    }));
  }
}
