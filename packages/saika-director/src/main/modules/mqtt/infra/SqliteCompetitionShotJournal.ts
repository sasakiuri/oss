import type Database from 'better-sqlite3';

import type {
  CompetitionShotObservation,
  DisplayShotObservation,
  ICompetitionShotJournal,
} from '../domain/ICompetitionShotJournal';

interface CompetitionShotObservationRow {
  id: string;
  competition_id: string;
  lane_id: string;
  session_id: string;
  shot_id: string;
  source_observation_id: string | null;
  x: number | null;
  y: number | null;
  legacy_raw_score_x10: number;
  device_score_x10: number | null;
  calculated_score_x10: number;
  calculated_score_available: number;
  effective_score_x10: number;
  target_profile_id: string | null;
  scoring_gauge_profile_id: string | null;
  inner_ten: number;
  mode: 'SIGHTING' | 'MATCH';
  fired_at: string;
  received_at: string;
  stage_index: number;
  scored: number;
  series_index: number;
  shot_number_in_series: number;
  is_recorded: number;
  is_replay: number;
  published_at: string;
  observed_at: string;
  payload_json: string;
}

type DisplayRow = {
  [K in keyof DisplayShotObservation]: DisplayShotObservation[K] extends Date
    ? string
    : DisplayShotObservation[K] extends boolean
      ? number
      : DisplayShotObservation[K];
};

export class SqliteCompetitionShotJournal implements ICompetitionShotJournal {
  private insert?: Database.Statement;
  private byCompetition?: Database.Statement<[string], CompetitionShotObservationRow>;
  private forDisplay?: Database.Statement<[string], DisplayRow>;

  constructor(private readonly db: Database.Database) {}

  /** Match only shots attributable to one session. Also flag Lanes with several identifiable sessions. */
  matchSourceSessions(
    competitionId: string,
    adopted: readonly { laneId: string; shotId: string | null; sourceId: string }[],
  ) {
    return this.db
      .prepare(
        `WITH origins AS (
 SELECT lane_id,shot_id, MIN(session_id) AS session_id
 FROM mqtt_competition_shot_observations WHERE competition_id = ?
 GROUP BY lane_id,shot_id HAVING MIN(session_id)=MAX(session_id)
 ), filed AS (
 SELECT json_extract(value,'$.laneId') AS laneId,json_extract(value,'$.shotId') AS shotId,
 json_extract(value,'$.sourceId') AS sourceId FROM json_each(?)
 )
 SELECT DISTINCT f.laneId, o.session_id AS sessionId, f.sourceId
 FROM filed f LEFT JOIN origins o ON o.lane_id=f.laneId AND o.shot_id=f.shotId
 UNION ALL SELECT lane_id, NULL, NULL FROM origins GROUP BY lane_id HAVING COUNT(DISTINCT session_id)>1`,
      )
      .all(competitionId, JSON.stringify(adopted)) as {
      laneId: string;
      sessionId: string | null;
      sourceId: string | null;
    }[];
  }

  /** All observations count here, including ambiguous shot IDs. */
  sessionsByLane(competitionId: string) {
    const rows = this.db
      .prepare(
        `SELECT lane_id, MIN(session_id) AS first, MAX(session_id) AS last
 FROM mqtt_competition_shot_observations WHERE competition_id=? GROUP BY lane_id`,
      )
      .all(competitionId) as { lane_id: string; first: string; last: string }[];
    return new Map(rows.map((row) => [row.lane_id, row.first === row.last ? row.first : null]));
  }

  append(observation: CompetitionShotObservation): void {
    this.insert ??= this.db.prepare(
      `INSERT INTO mqtt_competition_shot_observations (
         id, competition_id, lane_id, session_id, shot_id, source_observation_id,
         x, y, legacy_raw_score_x10, device_score_x10, calculated_score_x10,
         calculated_score_available, effective_score_x10, target_profile_id, scoring_gauge_profile_id,
         inner_ten, mode, fired_at, received_at, stage_index,
         scored, series_index, shot_number_in_series, is_recorded, is_replay,
         published_at, observed_at, payload_json
       ) VALUES (
         @id, @competitionId, @laneId, @sessionId, @shotId, @sourceObservationId,
         @x, @y, @legacyRawScoreX10, @deviceScoreX10, @calculatedScoreX10,
         @calculatedScoreAvailable, @effectiveScoreX10, @targetProfileId, @scoringGaugeProfileId,
         @innerTen, @mode, @firedAt, @receivedAt, @stageIndex,
         @scored, @seriesIndex, @shotNumberInSeries, @isRecorded, @isReplay,
         @publishedAt, @observedAt, @payloadJson
       )`,
    );
    this.insert.run({
      ...observation,
      innerTen: Number(observation.innerTen),
      calculatedScoreAvailable: Number(observation.calculatedScoreAvailable),
      scored: Number(observation.scored),
      isRecorded: Number(observation.isRecorded),
      isReplay: Number(observation.isReplay),
      firedAt: observation.firedAt.toISOString(),
      receivedAt: observation.receivedAt.toISOString(),
      publishedAt: observation.publishedAt.toISOString(),
      observedAt: observation.observedAt.toISOString(),
    });
  }

  findByCompetition(competitionId: string): CompetitionShotObservation[] {
    this.byCompetition ??= this.db.prepare(
      `SELECT * FROM mqtt_competition_shot_observations
       WHERE competition_id = ?
       ORDER BY observed_at, id`,
    );
    return this.byCompetition.all(competitionId).map(toDomain);
  }

  findForDisplay(competitionId: string): DisplayShotObservation[] {
    this.forDisplay ??= this.db.prepare(
      `SELECT lane_id AS laneId, session_id AS sessionId, shot_id AS shotId, x, y,
              device_score_x10 AS deviceScoreX10, calculated_score_x10 AS calculatedScoreX10,
              calculated_score_available AS calculatedScoreAvailable, effective_score_x10 AS effectiveScoreX10,
              target_profile_id AS targetProfileId, inner_ten AS innerTen, mode, fired_at AS firedAt,
              stage_index AS stageIndex, scored, series_index AS seriesIndex,
              shot_number_in_series AS shotNumberInSeries, is_recorded AS isRecorded, published_at AS publishedAt
       FROM mqtt_competition_shot_observations
       WHERE competition_id = ?
       ORDER BY observed_at, id`,
    );
    return this.forDisplay.all(competitionId).map((row) => ({
      ...row,
      calculatedScoreAvailable: row.calculatedScoreAvailable === 1,
      innerTen: row.innerTen === 1,
      firedAt: new Date(row.firedAt),
      scored: row.scored === 1,
      isRecorded: row.isRecorded === 1,
      publishedAt: new Date(row.publishedAt),
    }));
  }
}

function toDomain(row: CompetitionShotObservationRow): CompetitionShotObservation {
  return {
    id: row.id,
    competitionId: row.competition_id,
    laneId: row.lane_id,
    sessionId: row.session_id,
    shotId: row.shot_id,
    sourceObservationId: row.source_observation_id,
    x: row.x,
    y: row.y,
    legacyRawScoreX10: row.legacy_raw_score_x10,
    deviceScoreX10: row.device_score_x10,
    calculatedScoreX10: row.calculated_score_x10,
    calculatedScoreAvailable: row.calculated_score_available === 1,
    effectiveScoreX10: row.effective_score_x10,
    targetProfileId: row.target_profile_id,
    scoringGaugeProfileId: row.scoring_gauge_profile_id,
    innerTen: row.inner_ten === 1,
    mode: row.mode,
    firedAt: new Date(row.fired_at),
    receivedAt: new Date(row.received_at),
    stageIndex: row.stage_index,
    scored: row.scored === 1,
    seriesIndex: row.series_index,
    shotNumberInSeries: row.shot_number_in_series,
    isRecorded: row.is_recorded === 1,
    isReplay: row.is_replay === 1,
    publishedAt: new Date(row.published_at),
    observedAt: new Date(row.observed_at),
    payloadJson: row.payload_json,
  };
}
