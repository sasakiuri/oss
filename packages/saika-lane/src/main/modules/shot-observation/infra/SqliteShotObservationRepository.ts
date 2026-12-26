// SPDX-License-Identifier: Apache-2.0

import type Database from 'better-sqlite3';

import type { ShotTimestampSource } from '@/main/shared-infra/ShotTimestampSource';

import type { IShotObservationRepository } from '../domain/IShotObservationRepository';
import {
  ShotObservation,
  type ShotObservationOutcome,
  type ShotObservationOutcomeType,
} from '../domain/ShotObservation';
import {
  parseShotObservationEvidence,
  serializeShotObservationEvidence,
  type ShotObservationEvidence,
} from '../domain/ShotObservationEvidence';

interface ObservationRow {
  id: string;
  x: number | null;
  y: number | null;
  device_score_x10: number | null;
  fired_at: string;
  received_at: string;
  reported_mode: 'SIGHTING' | 'MATCH' | null;
  raw_frame_hex: string | null;
  timestamp_source: ShotTimestampSource;
}

interface OutcomeRow {
  id: string;
  observation_id: string;
  outcome_type: ShotObservationOutcomeType;
  decided_at: string;
  session_id: string | null;
  detail: string | null;
}

export class SqliteShotObservationRepository implements IShotObservationRepository {
  private readonly insertObservation: Database.Statement<[ReturnType<typeof observationParams>]>;
  private readonly insertOutcome: Database.Statement<[ReturnType<typeof outcomeParams>]>;
  private readonly selectObservation: Database.Statement<[string], ObservationRow>;
  private readonly selectOutcomes: Database.Statement<[string], OutcomeRow>;

  async findBySessionAndOutcome(
    sessionId: string,
    outcome: ShotObservationOutcomeType,
  ): Promise<readonly ShotObservationEvidence[]> {
    const rows = this.db
      .prepare<[string, ShotObservationOutcomeType], { payload_json: string }>(
        `SELECT evidence.payload_json FROM shot_observation_outcomes AS outcome
      JOIN shot_observation_evidence_outbox AS evidence ON evidence.outcome_id = outcome.id
      WHERE outcome.session_id = ? AND outcome.outcome_type = ? ORDER BY evidence.created_at, evidence.rowid`,
      )
      .all(sessionId, outcome);
    return rows.map((row) => parseShotObservationEvidence(row.payload_json));
  }

  constructor(private readonly db: Database.Database) {
    this.insertObservation = db.prepare(`
      INSERT INTO shot_observations (
        id, x, y, device_score_x10, fired_at, received_at, reported_mode, raw_frame_hex, timestamp_source
      ) VALUES (
        @id, @x, @y, @deviceScoreX10, @firedAt, @receivedAt, @reportedMode, @rawFrameHex, @timestampSource
      )
    `);
    this.insertOutcome = db.prepare(`
      INSERT INTO shot_observation_outcomes (
        id, observation_id, outcome_type, decided_at, session_id, detail
      ) VALUES (
        @id, @observationId, @type, @decidedAt, @sessionId, @detail
      )
    `);
    this.selectObservation = db.prepare('SELECT * FROM shot_observations WHERE id = ?');
    this.selectOutcomes = db.prepare(
      'SELECT * FROM shot_observation_outcomes WHERE observation_id = ? ORDER BY decided_at, id',
    );
  }

  async append(observation: ShotObservation): Promise<void> {
    this.insertObservation.run(observationParams(observation));
  }

  async appendOutcome(outcome: ShotObservationOutcome): Promise<void> {
    this.insertOutcome.run(outcomeParams(outcome));
  }

  async appendOutcomeWithEvidence(outcome: ShotObservationOutcome, evidence: ShotObservationEvidence): Promise<void> {
    if (evidence.outcomeId !== outcome.id || evidence.observationId !== outcome.observationId) {
      throw new Error('Outbound evidence does not match the observation outcome');
    }
    this.db.transaction(() => {
      this.insertOutcome.run(outcomeParams(outcome));
      this.db
        .prepare<[evidenceId: string, observationId: string, outcomeId: string, payload: string, createdAt: string]>(
          `INSERT INTO shot_observation_evidence_outbox (
             evidence_id, observation_id, outcome_id, payload_json, created_at, published_at
           ) VALUES (?, ?, ?, ?, ?, NULL)`,
        )
        .run(
          evidence.evidenceId,
          evidence.observationId,
          evidence.outcomeId,
          serializeShotObservationEvidence(evidence),
          evidence.decidedAt.toISOString(),
        );
    })();
  }

  async findById(id: string): Promise<ShotObservation | null> {
    const row = this.selectObservation.get(id);
    if (!row) return null;
    return ShotObservation.reconstruct({
      id: row.id,
      x: row.x,
      y: row.y,
      deviceScoreX10: row.device_score_x10,
      firedAt: new Date(row.fired_at),
      receivedAt: new Date(row.received_at),
      reportedMode: row.reported_mode,
      rawFrameHex: row.raw_frame_hex,
      timestampSource: row.timestamp_source,
    });
  }

  async findOutcomes(observationId: string): Promise<readonly ShotObservationOutcome[]> {
    return this.selectOutcomes.all(observationId).map((row) =>
      Object.freeze({
        id: row.id,
        observationId: row.observation_id,
        type: row.outcome_type,
        decidedAt: new Date(row.decided_at),
        sessionId: row.session_id,
        detail: row.detail,
      }),
    );
  }
}

function observationParams(observation: ShotObservation) {
  return {
    id: observation.id,
    x: observation.x,
    y: observation.y,
    deviceScoreX10: observation.deviceScoreX10,
    firedAt: observation.firedAt.toISOString(),
    receivedAt: observation.receivedAt.toISOString(),
    reportedMode: observation.reportedMode,
    rawFrameHex: observation.rawFrameHex,
    timestampSource: observation.timestampSource,
  };
}

function outcomeParams(outcome: ShotObservationOutcome) {
  return {
    id: outcome.id,
    observationId: outcome.observationId,
    type: outcome.type,
    decidedAt: outcome.decidedAt.toISOString(),
    sessionId: outcome.sessionId,
    detail: outcome.detail,
  };
}
