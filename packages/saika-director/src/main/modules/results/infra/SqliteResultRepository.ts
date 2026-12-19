import type Database from 'better-sqlite3';
import type { IResultRepository, SubmittedResultSession } from '../domain/IResultRepository';
import { Result } from '../domain/Result';
import { ResultId } from '../domain/ResultId';
import type { SqliteResultCompetitionScope } from './SqliteResultCompetitionScope';
import { EventId, ParticipantId } from '@/main/modules/championship';
import type { RankingShotEvidence } from '@/shared/competitionTypes';
import { Logger } from '@/shared/logging';

const logger = Logger.create('SqliteResultRepository');

// Re-filing a confirmed row reuses its immutable Result, even after deleting the old row.
// Keep damaged JSON out of the domain record and write the original bytes back for that record only.
const originalEvidence = new WeakMap<Result, string>();

interface ResultRow {
  id: string;
  event_id: string;
  participant_id: string;
  player_name: string;
  family_name: string | null;
  affiliation: string;
  total_score: number;
  series1: number;
  series2: number;
  series3: number;
  series4: number;
  series5: number;
  series6: number;
  shots_detail: string;
  relay_number: number;
  confirmed_at: string;
  status: 'published' | 'confirmed';
  source_competition_id: string | null;
  source_lane_id: string | null;
  ranking_shots_detail: string;
  series_scores_json: string | null;
}

export class SqliteResultRepository implements IResultRepository {
  constructor(
    private readonly db: Database.Database,
    private readonly scope: Pick<SqliteResultCompetitionScope, 'qualificationSourceSessions' | 'sharedSources'>,
  ) {}

  recordSourceHold(eventId: string, competitionId: string, participantId: string, subjectId: string): void {
    this.db
      .prepare(
        `INSERT INTO archived_result_holds (event_id,competition_id,participant_id,subject_id) VALUES (?,?,?,?)
      ON CONFLICT(event_id,competition_id,participant_id,subject_id) DO NOTHING`,
      )
      .run(eventId, competitionId, participantId, subjectId);
  }

  transaction<T>(file: () => T): T {
    return this.db.transaction(file).immediate();
  }

  save(result: Result): void {
    const stmt = this.db.prepare(`
      INSERT OR REPLACE INTO results (
        id, event_id, participant_id, player_name, family_name, affiliation,
        total_score, series1, series2, series3, series4, series5, series6,
        shots_detail, ranking_shots_detail, series_scores_json, relay_number, confirmed_at, status,
        source_competition_id, source_lane_id
      )
      VALUES (
        @id, @eventId, @participantId, @playerName, @familyName, @affiliation,
        @totalScore, @series1, @series2, @series3, @series4, @series5, @series6,
        @shotsDetail, @rankingShotsDetail, @seriesScoresJson, @relayNumber, @confirmedAt, @status,
        @sourceCompetitionId, @sourceLaneId
      )
    `);
    const seriesScores = result.seriesScores;
    stmt.run({
      id: result.id.value,
      eventId: result.eventId.value,
      participantId: result.participantId.value,
      playerName: result.playerName,
      familyName: result.familyName,
      affiliation: result.affiliation,
      totalScore: result.totalScore,
      series1: seriesScores[0] ?? 0,
      series2: seriesScores[1] ?? 0,
      series3: seriesScores[2] ?? 0,
      series4: seriesScores[3] ?? 0,
      series5: seriesScores[4] ?? 0,
      series6: seriesScores[5] ?? 0,
      shotsDetail: JSON.stringify(result.shots),
      rankingShotsDetail: originalEvidence.get(result) ?? JSON.stringify(result.rankingShots),
      seriesScoresJson: JSON.stringify(seriesScores),
      relayNumber: result.relayNumber,
      confirmedAt: result.confirmedAt.toISOString(),
      status: result.status,
      sourceCompetitionId: result.sourceCompetitionId,
      sourceLaneId: result.sourceLaneId,
    });
  }

  replaceByCompetitionId(
    eventId: string,
    relayNumber: number,
    competitionId: string,
    results: Result[],
    submittedSessions?: ReadonlyMap<string, SubmittedResultSession>,
  ): void {
    for (const result of results) {
      if (result.sourceCompetitionId !== null && result.sourceCompetitionId !== competitionId) {
        throw new Error(
          `Result ${result.id.value} belongs to competition ${result.sourceCompetitionId}, not ${competitionId}`,
        );
      }
    }

    const deleteStatement = this.db.prepare(
      'DELETE FROM results WHERE event_id = ? AND relay_number = ? AND source_competition_id = ? AND participant_id NOT IN (SELECT value FROM json_each(?))',
    );
    const transaction = this.db.transaction((items: Result[]) => {
      if (submittedSessions) {
        const filed = this.scope.qualificationSourceSessions(competitionId);
        let shared: ReturnType<SqliteResultCompetitionScope['sharedSources']> | undefined;
        const isShared = (entrant: string, lane: string, session: string) =>
          (shared ??= this.scope.sharedSources(eventId, competitionId))(entrant, lane, session);
        for (const result of items) {
          const entrant = result.participantId.value;
          const submitted = submittedSessions.get(entrant);
          if (!submitted || !result.sourceLaneId) continue;
          const session = submitted.id;
          const lane = filed.get(result.sourceLaneId);
          if (lane?.has(session) && lane.get(session) !== entrant) {
            throw new Error(`Archived session ${session} does not identify participant ${entrant}`);
          }
          this.recordSourceAssignment(eventId, competitionId, result.sourceLaneId, entrant, submitted, lane, isShared);
        }
      }
      const held = [...(submittedSessions ?? [])].filter(([, session]) => session.held).map(([entrant]) => entrant);
      deleteStatement.run(eventId, relayNumber, competitionId, JSON.stringify(held));
      for (const result of items) {
        this.save(result);
      }
    });
    transaction.immediate(results);
  }

  private recordSourceAssignment(
    eventId: string,
    competitionId: string,
    laneId: string,
    entrant: string,
    submitted: SubmittedResultSession,
    owners: ReadonlyMap<string, string | null> | undefined,
    isShared: (entrant: string, laneId: string, session: string) => boolean,
  ): void {
    const { id: session, assignment } = submitted;
    if (assignment === null) throw new Error(`Unverified source assignment for archived session ${session}`);
    const key = { competitionId, laneId, session };
    const previous = this.db
      .prepare(
        `SELECT event_id, participant_id, assigned_at, session_started_at, registered_session_id
      FROM qualification_source_assignments WHERE competition_id=@competitionId AND lane_id=@laneId AND session_id=@session`,
      )
      .get(key) as
      | {
          event_id: string;
          participant_id: string;
          assigned_at: string;
          session_started_at: string;
          registered_session_id: string | null;
        }
      | undefined;
    if (previous) {
      if (
        previous.event_id !== eventId ||
        previous.participant_id !== entrant ||
        (assignment &&
          (previous.assigned_at !== assignment.assignedAt ||
            previous.session_started_at !== assignment.sessionStartedAt ||
            previous.registered_session_id !== (assignment.registeredSessionId ?? null)))
      ) {
        throw new Error(`Conflicting source assignment for archived session ${session}`);
      }
      return;
    }
    if (assignment) {
      this.db
        .prepare(
          `INSERT INTO qualification_source_assignments
        (event_id,competition_id,lane_id,session_id,participant_id,assigned_at,session_started_at,registered_session_id)
        VALUES (@eventId,@competitionId,@laneId,@session,@entrant,@assignedAt,@startedAt,@registered)`,
        )
        .run({
          ...key,
          eventId,
          entrant,
          assignedAt: assignment.assignedAt,
          startedAt: assignment.sessionStartedAt,
          registered: assignment.registeredSessionId ?? null,
        });
      return;
    }
    if (isShared(entrant, laneId, session) || (owners && new Set(owners.values()).size > 1)) {
      throw new Error(`Unverified session ${session} on Lane ${laneId}; review the source before filing its result`);
    }
  }

  findById(id: string): Result | null {
    const stmt = this.db.prepare('SELECT * FROM results WHERE id = ?');
    const row = stmt.get(id) as ResultRow | undefined;
    if (!row) return null;
    return this.toEntity(row);
  }

  findByEventId(eventId: string): Result[] {
    const stmt = this.db.prepare('SELECT * FROM results WHERE event_id = ? ORDER BY total_score DESC');
    const rows = stmt.all(eventId) as ResultRow[];
    return rows.map((row) => this.toEntity(row));
  }

  findByParticipantId(participantId: string): Result | null {
    const stmt = this.db.prepare('SELECT * FROM results WHERE participant_id = ?');
    const row = stmt.get(participantId) as ResultRow | undefined;
    if (!row) return null;
    return this.toEntity(row);
  }

  findByEventIdAndRelay(eventId: string, relayNumber: number): Result[] {
    const stmt = this.db.prepare(
      'SELECT * FROM results WHERE event_id = ? AND relay_number = ? ORDER BY total_score DESC',
    );
    const rows = stmt.all(eventId, relayNumber) as ResultRow[];
    return rows.map((row) => this.toEntity(row));
  }

  findByCompetitionId(eventId: string, relayNumber: number, competitionId: string): Result[] {
    const stmt = this.db.prepare(
      `SELECT * FROM results
       WHERE event_id = ? AND relay_number = ? AND source_competition_id = ?
       ORDER BY total_score DESC`,
    );
    const rows = stmt.all(eventId, relayNumber, competitionId) as ResultRow[];
    return rows.map((row) => this.toEntity(row));
  }

  updateStatus(resultIds: string[], status: 'published' | 'confirmed'): void {
    if (resultIds.length === 0) return;

    const placeholders = resultIds.map(() => '?').join(', ');
    const stmt = this.db.prepare(`UPDATE results SET status = ? WHERE id IN (${placeholders})`);
    stmt.run(status, ...resultIds);
  }

  private toEntity(row: ResultRow): Result {
    const extended = row.series_scores_json !== null;
    const evidence = parseRankingShots(row.ranking_shots_detail);
    const result = Result.reconstruct({
      id: ResultId.create(row.id),
      eventId: EventId.create(row.event_id),
      participantId: ParticipantId.create(row.participant_id),
      playerName: row.player_name,
      affiliation: row.affiliation,
      totalScore: row.total_score,
      seriesScores: extended
        ? parseScoreArray(row.series_scores_json!, row.id, 'series')
        : [row.series1, row.series2, row.series3, row.series4, row.series5, row.series6],
      shots: extended ? parseScoreArray(row.shots_detail, row.id, 'shots') : legacyShots(row.shots_detail, row.id),
      relayNumber: row.relay_number,
      confirmedAt: new Date(row.confirmed_at),
      status: row.status,
      sourceCompetitionId: row.source_competition_id,
      familyName: row.family_name ?? row.player_name,
      sourceLaneId: row.source_lane_id,
      rankingShots: evidence ?? [],
    });
    if (!evidence || evidence.includes(null)) originalEvidence.set(result, row.ranking_shots_detail);
    return result;
  }
}

/**
 * The shots of a six-column row, padded to the 60 shots such a row always held. Unreadable shot data reads as no
 * shots, as it always has, and is logged.
 */
function legacyShots(json: string, resultId: string): number[] {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch (error) {
    logger.error('Failed to parse shots JSON', {
      resultId,
      shotsJson: json,
      originalError: error instanceof Error ? error.message : String(error),
    });
    return [];
  }
  if (!Array.isArray(value) || !value.every((shot): shot is number => typeof shot === 'number')) {
    logger.warn('Invalid shots JSON format: expected an array of numbers', { resultId, shotsJson: json });
    return [];
  }
  const shots = [...value];
  while (shots.length < 60) shots.push(0);
  return shots;
}

function parseScoreArray(json: string, resultId: string, field: string): number[] {
  const value: unknown = JSON.parse(json);
  if (!Array.isArray(value) || !value.every((score) => typeof score === 'number' && Number.isFinite(score))) {
    throw new Error(`Result ${resultId} has invalid stored ${field} scores`);
  }
  return value;
}

function parseRankingShots(value: string): (RankingShotEvidence | null)[] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.map((shot) => (isRankingShotEvidence(shot) ? shot : null)) : null;
  } catch {
    // Legacy/corrupt evidence must not prevent the effective result from loading.
    return null;
  }
}

function isRankingShotEvidence(value: unknown): value is RankingShotEvidence {
  if (typeof value !== 'object' || value === null) return false;
  const shot = value as Record<string, unknown>;
  return (
    typeof shot.ringScore === 'number' &&
    Number.isFinite(shot.ringScore) &&
    (shot.decimalScore === null || (typeof shot.decimalScore === 'number' && Number.isFinite(shot.decimalScore))) &&
    (shot.innerTen === null || typeof shot.innerTen === 'boolean') &&
    (shot.shotId === null || typeof shot.shotId === 'string') &&
    typeof shot.seriesIndex === 'number' &&
    Number.isInteger(shot.seriesIndex) &&
    shot.seriesIndex >= 0
  );
}
