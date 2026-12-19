import type Database from 'better-sqlite3';

import { assertSupportedFinalCommandScript } from '@sasakiuri/saika-rules';

import type {
  ShootOffRoundClosedMetadata,
  ShootOffRoundShot,
  ShootOffStartedMetadata,
  ShootOffUnitScore,
} from '../domain/FinalOperationEntryMetadata';
import type { FinalOperationShootOffUnit } from '../domain/FinalOperationShootOffUnit';
import type {
  FinalOperationEntry,
  FinalOperationRun,
  FinalOperationShootOffShot,
  IFinalOperationRepository,
} from '../domain/IFinalOperationRepository';

interface RunRow {
  id: string;
  competition_id: string;
  event_id: string | null;
  competition_type_id: string;
  rule_pack_id: string;
  script_version: string;
  script_snapshot_json: string;
  scheduled_start_at: string;
  created_by: string;
  created_at: string;
}

type EntryRow = {
  id: string;
  run_id: string;
  branch: 'MAIN' | 'SHOOT_OFF';
  iteration: number;
  command_id: string | null;
  eligible_lane_ids_json: string;
  statement: string;
  official_name: string;
  recorded_at: string;
  metadata_json: string | null;
} & StoredStep<FinalOperationEntry>;

type StoredStep<T extends FinalOperationEntry> = T extends FinalOperationEntry
  ? {
      entry_type: T['entryType'];
      step_id: T['stepId'];
      step_snapshot_json: T['stepSnapshot'] extends null ? null : string;
      confirmation_entry_id: T['confirmationEntryId'];
      execution_status: T['executionStatus'];
    }
  : never;

interface ShootOffShotRow {
  id: string;
  run_id: string;
  iteration: number;
  lane_id: string;
  shot_id: string;
  score_x10: number;
  source_score_x10: number;
  x: number | null;
  y: number | null;
  fired_at: string;
  observed_at: string;
}

export class SqliteFinalOperationRepository implements IFinalOperationRepository {
  constructor(private readonly db: Database.Database) {}
  competitionIdsForEvent(eventId: string): string[] {
    const rows = this.db
      .prepare('SELECT DISTINCT competition_id AS id FROM final_operation_runs WHERE event_id=?')
      .all(eventId) as { id: string }[];
    return rows.map((row) => row.id);
  }

  insertRun(run: FinalOperationRun): void {
    assertSupportedFinalCommandScript(run.script);
    this.db
      .prepare(
        `INSERT INTO final_operation_runs (
          id, competition_id, event_id, competition_type_id, rule_pack_id, script_version,
          script_snapshot_json, scheduled_start_at, created_by, created_at
        ) VALUES (
          @id, @competitionId, @eventId, @competitionTypeId, @rulePackId, @scriptVersion,
          @scriptSnapshotJson, @scheduledStartAt, @createdBy, @createdAt
        )`,
      )
      .run({ ...run, scriptSnapshotJson: JSON.stringify(run.script) });
  }

  appendEntry(entry: FinalOperationEntry): void {
    this.db
      .prepare(
        `INSERT INTO final_operation_entries (
          id, run_id, entry_type, branch, iteration, step_id, step_snapshot_json,
          confirmation_entry_id, execution_status, command_id, eligible_lane_ids_json,
          statement, official_name, recorded_at, metadata_json
        ) VALUES (
          @id, @runId, @entryType, @branch, @iteration, @stepId, @stepSnapshotJson,
          @confirmationEntryId, @executionStatus, @commandId, @eligibleLaneIdsJson,
          @statement, @officialName, @recordedAt, @metadataJson
        )`,
      )
      .run({
        ...entry,
        stepSnapshotJson: entry.stepSnapshot ? JSON.stringify(entry.stepSnapshot) : null,
        eligibleLaneIdsJson: JSON.stringify(entry.eligibleLaneIds),
        metadataJson: entry.metadata ? JSON.stringify(entry.metadata) : null,
      });
  }

  findRunById(id: string): FinalOperationRun | null {
    const row = this.db.prepare('SELECT * FROM final_operation_runs WHERE id = ?').get(id) as RunRow | undefined;
    return row ? toRun(row) : null;
  }

  findLatestRunByCompetition(competitionId: string): FinalOperationRun | null {
    const row = this.db
      .prepare(
        'SELECT * FROM final_operation_runs WHERE competition_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      )
      .get(competitionId) as RunRow | undefined;
    return row ? toRun(row) : null;
  }

  findEntriesByRun(runId: string): FinalOperationEntry[] {
    return (
      this.db
        .prepare('SELECT * FROM final_operation_entries WHERE run_id = ? ORDER BY recorded_at, rowid')
        .all(runId) as EntryRow[]
    ).map(toEntry);
  }

  appendShootOffShot(shot: FinalOperationShootOffShot): void {
    this.db
      .prepare(
        `INSERT INTO final_operation_shoot_off_shots (
          id, run_id, iteration, lane_id, shot_id, score_x10, source_score_x10, x, y, fired_at, observed_at
        ) VALUES (
          @id, @runId, @iteration, @laneId, @shotId, @scoreX10, @sourceScoreX10, @x, @y, @firedAt, @observedAt
        )`,
      )
      .run(shot);
  }

  findShootOffShotsByRun(runId: string): FinalOperationShootOffShot[] {
    return (
      this.db
        .prepare(
          `SELECT * FROM final_operation_shoot_off_shots
           WHERE run_id = ? ORDER BY iteration, observed_at, rowid`,
        )
        .all(runId) as ShootOffShotRow[]
    ).map(toShootOffShot);
  }
}

function toRun(row: RunRow): FinalOperationRun {
  const script = JSON.parse(row.script_snapshot_json) as FinalOperationRun['script'];
  assertSupportedFinalCommandScript(script);
  return {
    id: row.id,
    competitionId: row.competition_id,
    eventId: row.event_id,
    competitionTypeId: row.competition_type_id,
    rulePackId: row.rule_pack_id,
    scriptVersion: row.script_version,
    script,
    scheduledStartAt: row.scheduled_start_at,
    createdBy: row.created_by,
    createdAt: row.created_at,
  };
}

function toEntry(row: EntryRow): FinalOperationEntry {
  const fields = {
    id: row.id,
    runId: row.run_id,
    branch: row.branch,
    iteration: row.iteration,
    commandId: row.command_id,
    eligibleLaneIds: JSON.parse(row.eligible_lane_ids_json) as string[],
    statement: row.statement,
    officialName: row.official_name,
    recordedAt: row.recorded_at,
  };
  const metadata: unknown = row.metadata_json ? JSON.parse(row.metadata_json) : null;
  if (row.entry_type === 'ABORTED') {
    return {
      ...fields,
      entryType: row.entry_type,
      stepId: null,
      stepSnapshot: null,
      confirmationEntryId: null,
      executionStatus: null,
      metadata: null,
    };
  }
  const step = {
    ...fields,
    stepId: row.step_id,
    stepSnapshot: JSON.parse(row.step_snapshot_json) as NonNullable<FinalOperationEntry['stepSnapshot']>,
  };
  if (row.entry_type === 'EXECUTION_RESULT') {
    return {
      ...step,
      entryType: row.entry_type,
      confirmationEntryId: row.confirmation_entry_id,
      executionStatus: row.execution_status,
      metadata: null,
    };
  }
  const pending = { ...step, confirmationEntryId: row.confirmation_entry_id, executionStatus: row.execution_status };
  switch (row.entry_type) {
    case 'SHOOT_OFF_STARTED':
      return {
        ...pending,
        entryType: row.entry_type,
        metadata: metadata === null ? null : readShootOffStarted(metadata),
      };
    case 'SHOOT_OFF_ROUND_CLOSED':
      return {
        ...pending,
        entryType: row.entry_type,
        metadata: metadata === null ? null : readShootOffRoundClosed(metadata),
      };
    default:
      return { ...pending, entryType: row.entry_type, metadata: null };
  }
}

/** Reads a stored shoot-off start; a round started before the snapshot existed lacks units and the shot count. */
function readShootOffStarted(value: unknown): ShootOffStartedMetadata {
  const record = isRecord(value) ? value : {};
  const { checkpointStepId, shotsPerLane, units } = record;
  if (shotsPerLane !== undefined && (!Number.isInteger(shotsPerLane) || (shotsPerLane as number) <= 0)) {
    throw new Error('Stored shoot-off shot count is invalid');
  }
  if (units !== undefined && !Array.isArray(units)) throw new Error('Stored shoot-off scoring units are invalid');
  return {
    ...(typeof checkpointStepId === 'string' ? { checkpointStepId } : {}),
    ...(shotsPerLane !== undefined ? { shotsPerLane: shotsPerLane as number } : {}),
    ...(units !== undefined ? { units: units.map(readShootOffUnit) } : {}),
  };
}

function readShootOffUnit(candidate: unknown): FinalOperationShootOffUnit {
  if (
    !isRecord(candidate) ||
    typeof candidate.unitId !== 'string' ||
    typeof candidate.label !== 'string' ||
    !Array.isArray(candidate.laneIds) ||
    candidate.laneIds.some((laneId) => typeof laneId !== 'string')
  ) {
    throw new Error('Stored shoot-off scoring unit is invalid');
  }
  return { unitId: candidate.unitId, label: candidate.label, laneIds: candidate.laneIds as string[] };
}

/**
 * Reads a stored round outcome. Fields that are missing or malformed are left out or read as empty; an outcome
 * recorded before scoring units existed reads its eliminated and tied Lanes as one-Lane units.
 */
function readShootOffRoundClosed(value: unknown): ShootOffRoundClosedMetadata {
  const record = isRecord(value) ? value : {};
  const eliminatedLaneId = typeof record.eliminatedLaneId === 'string' ? record.eliminatedLaneId : null;
  const eliminatedLaneIds = readStrings(record.eliminatedLaneIds);
  const remainingTiedLaneIds = readStrings(record.remainingTiedLaneIds);
  const remainingTiedUnitIds = readStrings(record.remainingTiedUnitIds);
  const { minimumScoreX10, shotsPerLane, shots } = record;
  return {
    ...(typeof minimumScoreX10 === 'number' ? { minimumScoreX10 } : {}),
    eliminatedUnitId: typeof record.eliminatedUnitId === 'string' ? record.eliminatedUnitId : eliminatedLaneId,
    eliminatedUnitLabel: typeof record.eliminatedUnitLabel === 'string' ? record.eliminatedUnitLabel : null,
    eliminatedLaneIds: eliminatedLaneIds.length > 0 ? eliminatedLaneIds : eliminatedLaneId ? [eliminatedLaneId] : [],
    eliminatedLaneId,
    remainingTiedUnitIds: remainingTiedUnitIds.length > 0 ? remainingTiedUnitIds : remainingTiedLaneIds,
    remainingTiedLaneIds,
    unitScores: Array.isArray(record.unitScores) ? record.unitScores.flatMap(readUnitScore) : [],
    ...(Number.isInteger(shotsPerLane) && (shotsPerLane as number) > 0 ? { shotsPerLane: shotsPerLane as number } : {}),
    ...(Array.isArray(shots) ? { shots: shots.flatMap(readRoundShot) } : {}),
  };
}

function readUnitScore(candidate: unknown): ShootOffUnitScore[] {
  if (!isRecord(candidate)) return [];
  const laneIds = readStrings(candidate.laneIds);
  if (
    typeof candidate.unitId !== 'string' ||
    typeof candidate.label !== 'string' ||
    typeof candidate.scoreX10 !== 'number' ||
    laneIds.length === 0
  ) {
    return [];
  }
  return [{ unitId: candidate.unitId, label: candidate.label, laneIds, scoreX10: candidate.scoreX10 }];
}

function readRoundShot(candidate: unknown): ShootOffRoundShot[] {
  if (
    !isRecord(candidate) ||
    typeof candidate.laneId !== 'string' ||
    typeof candidate.shotId !== 'string' ||
    typeof candidate.scoreX10 !== 'number'
  ) {
    return [];
  }
  return [
    {
      laneId: candidate.laneId,
      shotId: candidate.shotId,
      scoreX10: candidate.scoreX10,
      ...(typeof candidate.sourceScoreX10 === 'number' ? { sourceScoreX10: candidate.sourceScoreX10 } : {}),
    },
  ];
}

function readStrings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function toShootOffShot(row: ShootOffShotRow): FinalOperationShootOffShot {
  return {
    id: row.id,
    runId: row.run_id,
    iteration: row.iteration,
    laneId: row.lane_id,
    shotId: row.shot_id,
    scoreX10: row.score_x10,
    sourceScoreX10: row.source_score_x10,
    x: row.x,
    y: row.y,
    firedAt: row.fired_at,
    observedAt: row.observed_at,
  };
}
