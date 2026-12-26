// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';
import type {
  FiledTeamComposition,
  FiledTeamEntry,
  IFiledTeamEntrySource,
  TeamCompositionMember,
} from '../application/TeamResultPorts';

export class SqliteFiledTeamEntries implements IFiledTeamEntrySource {
  constructor(private readonly db: Database.Database) {}

  findByEventId(eventId: string): ReadonlyMap<string, FiledTeamEntry> {
    const rows = this.db
      .prepare<[string], FiledTeamEntry & { participantId: string }>(
        `
      SELECT participant_id AS participantId, team_id AS teamId, team_name AS teamName,
        nation_code AS nationCode, gender, source
      FROM filed_team_entries WHERE event_id = ?
    `,
      )
      .all(eventId);
    return new Map(rows.map((row) => [row.participantId, row]));
  }

  /** The result each filed entry of the event came from, by participant. */
  resultSources(eventId: string) {
    return this.db
      .prepare<[string], { participantId: string; resultId: string; filedTeamId: string | null }>(
        'SELECT participant_id AS participantId,source_result_id AS resultId,team_id AS filedTeamId FROM filed_team_entries WHERE event_id=? ORDER BY participant_id',
      )
      .all(eventId);
  }

  compositions(eventId: string): FiledTeamComposition[] {
    type Row = Omit<FiledTeamComposition, 'members'> & TeamCompositionMember;
    const rows = this.db.prepare<[string], Row>(`
      SELECT v.team_id AS teamId, v.revision, v.source, v.source_result_id AS sourceResultId, v.recorded_at AS recordedAt,
        m.participant_id AS participantId, m.player_name AS playerName, m.family_name AS familyName,
        m.team_name AS teamName, m.nation_code AS nationCode, m.gender, m.entry_status AS entryStatus
      FROM current_team_composition_versions v
      JOIN team_composition_members m USING (event_id,team_id,revision)
      WHERE v.event_id=? ORDER BY v.team_id, m.sort_order, m.participant_id
    `);
    const teams = new Map<string, FiledTeamComposition>();
    for (const { teamId, revision, source, sourceResultId, recordedAt, ...member } of rows.iterate(eventId)) {
      const team = teams.get(teamId) ?? {
        teamId,
        revision,
        source,
        sourceResultId,
        recordedAt,
        members: Array<TeamCompositionMember>(),
      };
      team.members.push(member);
      teams.set(teamId, team);
    }
    return [...teams.values()];
  }
}
