// SPDX-License-Identifier: Apache-2.0
import type { ResultScope } from '@/shared/ipc/contracts';
import type Database from 'better-sqlite3';

/**
 * Finds the competitions behind an event's imported results. Finals can also be linked
 * by operation runs and control decisions before a result has been imported.
 */
export class SqliteResultCompetitionScope {
  constructor(
    private readonly db: Database.Database,
    private readonly observations: {
      matchSourceSessions(
        competitionId: string,
        adopted: readonly { laneId: string; shotId: string | null; sourceId: string }[],
      ): readonly { laneId: string; sessionId: string | null; sourceId: string | null }[];
      sessionsByLane(competitionId: string): ReadonlyMap<string, string | null>;
    },
    private readonly assignments: { sharedParticipantIds(eventId: string): ReadonlySet<string> },
    private readonly finals: readonly { competitionIdsForEvent(eventId: string): readonly string[] }[],
  ) {}

  qualificationSourceSessions(competitionId: string): ReadonlyMap<string, ReadonlyMap<string, string | null>> {
    // Keep Lanes even when their filed result contains no identifiable ranking shots.
    const adopted = this.db
      .prepare(
        `SELECT r.source_lane_id AS laneId, r.participant_id AS sourceId,
    CASE WHEN s.type='object' THEN json_extract(s.value,'$.shotId') END AS shotId
    FROM results r LEFT JOIN json_each(
    CASE WHEN json_valid(r.ranking_shots_detail) THEN r.ranking_shots_detail ELSE '[]' END
    ) s WHERE r.source_competition_id=? AND r.source_lane_id IS NOT NULL`,
      )
      .all(competitionId) as { laneId: string; shotId: string | null; sourceId: string }[];
    const origins = this.observations.matchSourceSessions(competitionId, adopted);
    const registered = this.db
      .prepare(
        `SELECT lane_id AS laneId, session_id AS sessionId, participant_id AS sourceId
   FROM qualification_source_assignments WHERE competition_id=?`,
      )
      .all(competitionId) as { laneId: string; sessionId: string; sourceId: string }[];
    const sessions = new Map<string, Map<string, string | null>>();
    for (const { laneId, sessionId, sourceId } of [...origins, ...registered]) {
      const lane = sessions.get(laneId) ?? new Map<string, string | null>();
      if (sessionId !== null) {
        const previous = lane.get(sessionId);
        lane.set(sessionId, previous === undefined || previous === sourceId ? sourceId : null);
      }
      sessions.set(laneId, lane);
    }
    return sessions;
  }

  /** One lookup per filing, only needed for returns without a source assignment. */
  sharedSources(eventId: string, competitionId: string) {
    const shared = this.assignments.sharedParticipantIds(eventId);
    const sessions = this.observations.sessionsByLane(competitionId);
    return (entrant: string, laneId: string, session: string) => {
      const observed = sessions.get(laneId);
      return shared.has(entrant) || (observed !== undefined && observed !== session);
    };
  }

  /** A known source assignment can rule out a different event sharing the same competition. */
  pendingOutsideEvent(
    eventId: string,
    competitionId: string,
    pending: readonly { id: string; laneId: string; sessionId: string | null }[],
  ): ReadonlySet<string> {
    const rows = this.db
      .prepare(
        `WITH pending AS (
 SELECT json_extract(value,'$.id') AS id,json_extract(value,'$.laneId') AS lane_id,json_extract(value,'$.sessionId') AS session_id
 FROM json_each(@pending)
 ), attributed AS (
 SELECT o.id,a.event_id FROM pending o JOIN qualification_source_assignments a
 ON a.competition_id=@competitionId AND a.lane_id=o.lane_id AND (o.session_id IS NULL OR a.session_id=o.session_id)
 UNION SELECT o.id,h.event_id FROM pending o JOIN archived_result_holds h
 ON h.competition_id=@competitionId AND h.subject_id=o.id
 )
 SELECT id FROM attributed GROUP BY id HAVING MAX(event_id=@eventId)=0`,
      )
      .all({ eventId, competitionId, pending: JSON.stringify(pending) }) as { id: string }[];
    return new Set(rows.map((row) => row.id));
  }

  competitionIds(eventId: string, resultScope: ResultScope): string[] {
    if (resultScope === 'FINAL') {
      const ids = this.finals.flatMap((source) => source.competitionIdsForEvent(eventId));
      const individual = this.db
        .prepare(
          'SELECT DISTINCT source_competition_id FROM final_results WHERE event_id = ? AND source_competition_id IS NOT NULL',
        )
        .all(eventId) as { source_competition_id: string }[];
      for (const row of individual) ids.push(row.source_competition_id);
      // Match the BINARY ordering and duplicate elimination of a SQLite UNION.
      return [...new Set(ids)].sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
    }
    const query = `SELECT source_competition_id AS competition_id FROM results
           WHERE event_id = @eventId AND source_competition_id IS NOT NULL
           UNION SELECT competition_id FROM archived_result_holds WHERE event_id = @eventId`;
    const rows = this.db.prepare(query).all({ eventId }) as { competition_id: string }[];
    return rows.map((row) => row.competition_id);
  }
}
