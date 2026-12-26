// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { IAnnulledShotReader } from '@/main/modules/session/domain/IAnnulledShotReader';
import type { ISessionShotStore } from '@/main/modules/session/domain/ISessionShotStore';
import { fromShotSnapshot, toShotSnapshot, type ShotSnapshot } from '@/main/modules/session/domain/ShotSnapshot';

import type { IQualificationRecoveryAdjudicationRepository } from '../domain/IQualificationRecoveryAdjudicationRepository';
import {
  createQualificationRecoveryAdjudication,
  type QualificationRecoveryAdjudicationRecord,
  type QualificationRecoveryAdjudicationShotDisposition,
  type QualificationRecoveryAdjudicationTreatment,
} from '../domain/QualificationRecoveryAdjudication';

interface AdjudicationRow {
  id: string;
  run_id: string;
  competition_id: string;
  session_id: string;
  decision_id: string;
  interruption_id: string;
  treatment: QualificationRecoveryAdjudicationTreatment;
  stage_index: number;
  series_index: number;
  session_series_number: number;
  expected_recorded_shots: number;
  authorized_shots: number;
  decision_official_name: string;
  decision_rule_reference: string;
  decided_at: string;
  applied_by: string;
  statement: string;
  applied_at: string;
}

interface AdjudicationShotRow {
  disposition: QualificationRecoveryAdjudicationShotDisposition;
  shot_snapshot_json: string;
}

export class SqliteQualificationRecoveryAdjudicationRepository
  implements IQualificationRecoveryAdjudicationRepository, IAnnulledShotReader
{
  private readonly stmtAnnulledShotIds: Database.Statement<[string], { shot_id: string }>;

  constructor(
    private readonly db: Database.Database,
    private readonly sessionShots: ISessionShotStore,
  ) {
    this.stmtAnnulledShotIds = db.prepare(
      `SELECT evidence.shot_id
       FROM qualification_recovery_adjudication_shots evidence
       JOIN qualification_recovery_adjudications adjudication ON adjudication.id = evidence.adjudication_id
       WHERE adjudication.session_id = ? AND evidence.disposition = 'ANNULLED_ORIGINAL'`,
    );
  }

  append(adjudication: QualificationRecoveryAdjudicationRecord): QualificationRecoveryAdjudicationRecord {
    const validated = createQualificationRecoveryAdjudication(adjudication);
    return this.db.transaction(() => {
      const existing = this.findByRunId(validated.runId);
      if (existing) {
        if (JSON.stringify(serializeRecord(existing)) !== JSON.stringify(serializeRecord(validated))) {
          throw new Error(`Qualification recovery run ${validated.runId} has a different adjudication`);
        }
        return existing;
      }

      this.db
        .prepare(
          `INSERT INTO qualification_recovery_adjudications (
             id, run_id, competition_id, session_id, decision_id, interruption_id, treatment,
             stage_index, series_index, session_series_number, expected_recorded_shots, authorized_shots,
             decision_official_name, decision_rule_reference, decided_at, applied_by, statement, applied_at
           ) VALUES (
             @id, @runId, @competitionId, @sessionId, @decisionId, @interruptionId, @treatment,
             @stageIndex, @seriesIndex, @sessionSeriesNumber, @expectedRecordedShots, @authorizedShots,
             @decisionOfficialName, @decisionRuleReference, @decidedAt, @appliedBy, @statement, @appliedAt
           )`,
        )
        .run({
          ...validated,
          decidedAt: validated.decidedAt.toISOString(),
          appliedAt: validated.appliedAt.toISOString(),
        });

      const insertEvidence = this.db.prepare<
        [string, string, QualificationRecoveryAdjudicationShotDisposition, string]
      >(
        `INSERT INTO qualification_recovery_adjudication_shots (
           adjudication_id, shot_id, disposition, shot_snapshot_json
         ) VALUES (?, ?, ?, ?)`,
      );
      for (const entry of validated.shots) {
        insertEvidence.run(validated.id, entry.shot.id, entry.disposition, JSON.stringify(toShotSnapshot(entry.shot)));
        if (
          (entry.disposition === 'PRESERVED_ORIGINAL' &&
            !this.sessionShots.moveToSeries(validated.sessionId, entry.shot.id, validated.sessionSeriesNumber)) ||
          (entry.disposition === 'ANNULLED_ORIGINAL' && !this.sessionShots.has(validated.sessionId, entry.shot.id))
        )
          throw new Error(`Original shot ${entry.shot.id} is unavailable for adjudication`);
        if (entry.disposition === 'CREDITED_RECOVERY' || entry.disposition === 'CREDITED_MISS') {
          this.sessionShots.insert(validated.sessionId, entry.shot);
        }
      }

      return this.requireByRunId(validated.runId);
    })();
  }

  findByRunId(runId: string): QualificationRecoveryAdjudicationRecord | null {
    const row = this.db
      .prepare<[string], AdjudicationRow>('SELECT * FROM qualification_recovery_adjudications WHERE run_id = ?')
      .get(runId);
    if (!row) return null;
    const shotRows = this.db
      .prepare<[string], AdjudicationShotRow>(
        `SELECT disposition, shot_snapshot_json
         FROM qualification_recovery_adjudication_shots
         WHERE adjudication_id = ? ORDER BY rowid`,
      )
      .all(row.id);
    return createQualificationRecoveryAdjudication({
      id: row.id,
      runId: row.run_id,
      competitionId: row.competition_id,
      sessionId: row.session_id,
      decisionId: row.decision_id,
      interruptionId: row.interruption_id,
      treatment: row.treatment,
      stageIndex: row.stage_index,
      seriesIndex: row.series_index,
      sessionSeriesNumber: row.session_series_number,
      expectedRecordedShots: row.expected_recorded_shots,
      authorizedShots: row.authorized_shots,
      decisionOfficialName: row.decision_official_name,
      decisionRuleReference: row.decision_rule_reference,
      decidedAt: new Date(row.decided_at),
      appliedBy: row.applied_by,
      statement: row.statement,
      appliedAt: new Date(row.applied_at),
      shots: shotRows.map((shotRow) => ({
        disposition: shotRow.disposition,
        shot: fromShotSnapshot(JSON.parse(shotRow.shot_snapshot_json) as ShotSnapshot),
      })),
    });
  }

  /** The originals that an adjudication of the session annulled for a repeated series. */
  annulledShotIds(sessionId: string): string[] {
    return this.stmtAnnulledShotIds.all(sessionId).map((row) => row.shot_id);
  }

  private requireByRunId(runId: string): QualificationRecoveryAdjudicationRecord {
    const record = this.findByRunId(runId);
    if (!record) throw new Error(`Qualification recovery adjudication ${runId} was not persisted`);
    return record;
  }
}

function serializeRecord(record: QualificationRecoveryAdjudicationRecord) {
  return {
    ...record,
    decidedAt: record.decidedAt.toISOString(),
    appliedAt: record.appliedAt.toISOString(),
    shots: record.shots.map((entry) => ({ disposition: entry.disposition, shot: toShotSnapshot(entry.shot) })),
  };
}
