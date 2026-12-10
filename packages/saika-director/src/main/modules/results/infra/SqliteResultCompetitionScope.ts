// SPDX-License-Identifier: MIT
import type { ResultScope } from '@/shared/ipc/contracts';
import type Database from 'better-sqlite3';

/**
 * Finds the competitions that produced an event's results: qualification results by their source
 * competition, Finals by their operation runs, control decisions and imported Mixed Team results.
 */
export class SqliteResultCompetitionScope {
  constructor(private readonly db: Database.Database) {}

  qualificationSourceSessions(competitionId: string): ReadonlyMap<string, ReadonlyMap<string, string | null>> {
    // Follow the source IDs preserved on filed results. A delivery time or equal score cannot identify an entrant.
    const rows = this.db
      .prepare(
        `
      WITH origins AS (
        SELECT lane_id, shot_id, MIN(session_id) AS session_id
        FROM mqtt_competition_shot_observations WHERE competition_id = @competitionId
        GROUP BY lane_id, shot_id HAVING MIN(session_id) = MAX(session_id)
      ), adopted AS (
        SELECT r.source_lane_id AS lane_id, r.participant_id,
               CASE WHEN s.type = 'object' THEN json_extract(s.value, '$.shotId') END AS shot_id
        FROM results r LEFT JOIN json_each(
          CASE WHEN json_valid(r.ranking_shots_detail) THEN r.ranking_shots_detail ELSE '[]' END
        ) s
        WHERE r.source_competition_id = @competitionId AND r.source_lane_id IS NOT NULL
      ), sources AS (
        SELECT a.lane_id, o.session_id, a.participant_id
        FROM adopted a LEFT JOIN origins o ON o.lane_id = a.lane_id AND o.shot_id = a.shot_id
        UNION ALL SELECT lane_id, session_id, participant_id FROM qualification_source_assignments
        WHERE competition_id = @competitionId
        UNION ALL SELECT lane_id, NULL, NULL FROM origins GROUP BY lane_id HAVING COUNT(DISTINCT session_id) > 1
      )
      SELECT lane_id, session_id, CASE WHEN MIN(participant_id) = MAX(participant_id) THEN MIN(participant_id) END AS participant_id
      FROM sources GROUP BY lane_id, session_id
    `,
      )
      .all({ competitionId }) as { lane_id: string; session_id: string | null; participant_id: string | null }[];
    const sessions = new Map<string, Map<string, string | null>>();
    for (const row of rows) {
      const lane = sessions.get(row.lane_id) ?? new Map<string, string | null>();
      if (row.session_id !== null) lane.set(row.session_id, row.participant_id);
      sessions.set(row.lane_id, lane);
    }
    return sessions;
  }

  /** A known source assignment can rule out a different event sharing the same competition. */
  pendingOutsideEvent(eventId: string, competitionId: string): ReadonlySet<string> {
    const rows = this.db
      .prepare(
        `
      WITH attributed AS (
        SELECT o.lane_id, o.digest, a.event_id FROM pending_observation_originals o
        JOIN qualification_source_assignments a ON a.competition_id = o.competition_id
          AND a.lane_id = o.lane_id AND (o.session_id IS NULL OR a.session_id = o.session_id)
        WHERE o.competition_id = @competitionId
        UNION
        SELECT o.lane_id, o.digest, h.event_id FROM pending_observation_originals o
        JOIN archived_result_holds h ON h.competition_id = o.competition_id
          AND h.subject_id = 'pending:' || o.lane_id || ':' || o.digest
        WHERE o.competition_id = @competitionId
      )
      SELECT 'pending:' || lane_id || ':' || digest AS id FROM attributed
      GROUP BY lane_id, digest HAVING MAX(event_id = @eventId) = 0
      EXCEPT SELECT subject_id FROM archived_result_holds WHERE event_id = @eventId AND competition_id = @competitionId
    `,
      )
      .all({ eventId, competitionId }) as { id: string }[];
    return new Set(rows.map((row) => row.id));
  }

  competitionIds(eventId: string, resultScope: ResultScope): string[] {
    const query =
      resultScope === 'QUALIFICATION'
        ? `SELECT DISTINCT source_competition_id AS competition_id FROM results
           WHERE event_id = @eventId AND source_competition_id IS NOT NULL
           UNION SELECT competition_id FROM archived_result_holds WHERE event_id = @eventId`
        : `SELECT competition_id FROM final_operation_runs WHERE event_id = @eventId
           UNION SELECT competition_id FROM final_control_decisions WHERE event_id = @eventId
           UNION SELECT competition_id FROM mixed_team_final_decisions WHERE event_id = @eventId
           UNION SELECT source_competition_id AS competition_id FROM mixed_team_final_results WHERE event_id = @eventId`;
    const rows = this.db.prepare(query).all({ eventId }) as { competition_id: string }[];
    return rows.map((row) => row.competition_id);
  }
}
