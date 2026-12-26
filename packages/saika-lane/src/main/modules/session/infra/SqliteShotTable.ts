// SPDX-License-Identifier: Apache-2.0
import { parseScoringGaugeProfileId, parseTargetScoringProfileId } from '@sasakiuri/saika-rules';
import type Database from 'better-sqlite3';

import type { ISessionShotStore } from '@/main/modules/session/domain/ISessionShotStore';
import type { SessionStorageData } from '@/main/modules/session/domain/SessionStorageSchema';
import type { Shot } from '@/main/modules/session/domain/Shot';
import { parseShotCompetitionContext } from '@/main/modules/session/domain/ShotCompetitionContext';

/** One row of the `shots` table. Lane writes only the stored form's mode values; SessionFactory checks them again. */
interface ShotRow {
  id: string;
  sessionId: string;
  shotNumber: number;
  seriesNumber: number;
  impactPointX: number | null;
  impactPointY: number | null;
  score: number;
  innerTen: number;
  timestamp: string;
  mode: SessionStorageData['mode'];
  deviceScore: number | null;
  calculatedScore: number | null;
  receivedAt: string | null;
  observationId: string | null;
  targetProfileId: string | null;
  scoringGaugeProfileId: string | null;
  competitionContext: string | null;
}

type StoredShot = SessionStorageData['allShots'][number];

const COLUMNS = [
  'id',
  'sessionId',
  'shotNumber',
  'seriesNumber',
  'impactPointX',
  'impactPointY',
  'score',
  'innerTen',
  'timestamp',
  'mode',
  'deviceScore',
  'calculatedScore',
  'receivedAt',
  'observationId',
  'targetProfileId',
  'scoringGaugeProfileId',
  'competitionContext',
] as const satisfies readonly (keyof ShotRow)[];

const INSERT = `INSERT INTO shots (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map((column) => `@${column}`).join(', ')})`;

/** The IDs a statement leaves out, passed as one JSON array parameter. */
const NOT_LISTED = 'id NOT IN (SELECT value FROM json_each(?))';

/** The `shots` table of the session module: its one row format and every statement that reads or writes it. */
export class SqliteShotTable implements ISessionShotStore {
  private readonly stmtInsert: Database.Statement<[ShotRow]>;
  private readonly stmtUpsert: Database.Statement<[ShotRow]>;
  private readonly stmtMoveToSeries: Database.Statement<[seriesNumber: number, shotId: string, sessionId: string]>;
  private readonly stmtHas: Database.Statement<[shotId: string, sessionId: string], { 1: number }>;
  private readonly stmtSelectSession: Database.Statement<[sessionId: string, excludedIds: string], ShotRow>;
  private readonly stmtDeleteSession: Database.Statement<[sessionId: string, keptIds: string]>;

  constructor(db: Database.Database) {
    this.stmtInsert = db.prepare(INSERT);
    this.stmtUpsert = db.prepare(`${INSERT}
      ON CONFLICT(id) DO UPDATE SET ${COLUMNS.filter((column) => column !== 'id')
        .map((column) => `${column} = excluded.${column}`)
        .join(', ')}`);
    this.stmtMoveToSeries = db.prepare('UPDATE shots SET seriesNumber = ? WHERE id = ? AND sessionId = ?');
    this.stmtHas = db.prepare('SELECT 1 FROM shots WHERE id = ? AND sessionId = ?');
    this.stmtSelectSession = db.prepare(
      `SELECT ${COLUMNS.join(', ')} FROM shots WHERE sessionId = ? AND ${NOT_LISTED} ORDER BY shotNumber ASC`,
    );
    this.stmtDeleteSession = db.prepare(`DELETE FROM shots WHERE sessionId = ? AND ${NOT_LISTED}`);
  }

  insert(sessionId: string, shot: Shot): void {
    this.stmtInsert.run(toShotRow(sessionId, shot));
  }

  /** Stores the shot, replacing a stored shot with the same ID. */
  upsert(sessionId: string, shot: Shot): void {
    this.stmtUpsert.run(toShotRow(sessionId, shot));
  }

  moveToSeries(sessionId: string, shotId: string, seriesNumber: number): boolean {
    return this.stmtMoveToSeries.run(seriesNumber, shotId, sessionId).changes === 1;
  }

  has(sessionId: string, shotId: string): boolean {
    return this.stmtHas.get(shotId, sessionId) !== undefined;
  }

  /** The session's shots in shot-number order, in the stored form SessionFactory reads, without the excluded ones. */
  readSession(sessionId: string, excludedShotIds: readonly string[]): StoredShot[] {
    return this.stmtSelectSession.all(sessionId, JSON.stringify(excludedShotIds)).map(fromShotRow);
  }

  /** Removes the session's shots, except the kept ones, before a full save writes its current shots. */
  deleteSession(sessionId: string, keptShotIds: readonly string[]): void {
    this.stmtDeleteSession.run(sessionId, JSON.stringify(keptShotIds));
  }
}

function toShotRow(sessionId: string, shot: Shot): ShotRow {
  return {
    id: shot.id,
    sessionId,
    shotNumber: shot.shotNumber,
    seriesNumber: shot.seriesNumber,
    impactPointX: shot.impactPoint?.x ?? null,
    impactPointY: shot.impactPoint?.y ?? null,
    score: shot.score.value,
    innerTen: shot.innerTen ? 1 : 0,
    timestamp: shot.timestamp.toISOString(),
    mode: shot.mode.value,
    deviceScore: shot.deviceScore?.value ?? null,
    calculatedScore: shot.calculatedScore.value,
    receivedAt: shot.receivedAt.toISOString(),
    observationId: shot.sourceObservationId ?? null,
    targetProfileId: shot.targetProfileId ?? null,
    scoringGaugeProfileId: shot.scoringGaugeProfileId ?? null,
    competitionContext: shot.competitionContext ? JSON.stringify(shot.competitionContext) : null,
  };
}

function fromShotRow(row: ShotRow): StoredShot {
  return {
    id: row.id,
    shotNumber: row.shotNumber,
    impactPoint:
      row.impactPointX !== null && row.impactPointY !== null ? { x: row.impactPointX, y: row.impactPointY } : null,
    score: row.score,
    innerTen: row.innerTen !== 0,
    timestamp: row.timestamp,
    seriesNumber: row.seriesNumber,
    mode: row.mode,
    deviceScore: row.deviceScore ?? undefined,
    calculatedScore: row.calculatedScore ?? undefined,
    receivedAt: row.receivedAt ?? undefined,
    sourceObservationId: row.observationId ?? undefined,
    targetProfileId: row.targetProfileId === null ? undefined : parseTargetScoringProfileId(row.targetProfileId),
    scoringGaugeProfileId:
      row.scoringGaugeProfileId === null ? undefined : parseScoringGaugeProfileId(row.scoringGaugeProfileId),
    competitionContext:
      row.competitionContext === null ? undefined : parseShotCompetitionContext(JSON.parse(row.competitionContext)),
  };
}
