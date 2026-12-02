// SPDX-License-Identifier: MIT
import type { Migration } from './Migration';

export const migration103TeamCompositionVersions: Migration = {
  version: 103,
  name: 'team_composition_versions',
  up(db) {
    db.exec(`
      CREATE TABLE team_composition_versions (
        event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        team_id TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 1),
        source TEXT NOT NULL CHECK(source IN ('FIRST_TEAM_RESULT','MIGRATED_ROSTER')),
        source_result_id TEXT, recorded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
        PRIMARY KEY(event_id, team_id, revision),
        CHECK((source='FIRST_TEAM_RESULT') = (source_result_id IS NOT NULL))
      );
      CREATE TABLE team_composition_members (
        event_id TEXT NOT NULL, team_id TEXT NOT NULL, revision INTEGER NOT NULL,
        participant_id TEXT NOT NULL, player_name TEXT NOT NULL, family_name TEXT NOT NULL,
        sort_order INTEGER NOT NULL, team_name TEXT, nation_code TEXT, gender TEXT NOT NULL, entry_status TEXT NOT NULL,
        PRIMARY KEY(event_id, team_id, revision, participant_id),
        FOREIGN KEY(event_id, team_id, revision) REFERENCES team_composition_versions ON DELETE CASCADE
      );
      CREATE INDEX idx_team_composition_participant ON team_composition_members(event_id, participant_id);

      CREATE VIEW current_team_composition_versions AS
        SELECT v.* FROM team_composition_versions v WHERE v.revision=(
          SELECT MAX(revision) FROM team_composition_versions WHERE event_id=v.event_id AND team_id=v.team_id
        );
      CREATE VIEW current_team_composition_members AS
        SELECT m.* FROM team_composition_members m JOIN current_team_composition_versions v
          USING (event_id,team_id,revision);

      CREATE TRIGGER capture_initial_team_members AFTER INSERT ON team_composition_versions WHEN NEW.revision=1
      BEGIN
        INSERT INTO team_composition_members
          (event_id, team_id, revision, participant_id, player_name, family_name, sort_order,
           team_name, nation_code, gender, entry_status)
        SELECT NEW.event_id, NEW.team_id, NEW.revision, p.id, p.player_name, COALESCE(p.family_name,p.player_name),
          p.sort_order, CASE WHEN f.participant_id IS NULL THEN p.team_name ELSE f.team_name END,
          CASE WHEN f.participant_id IS NULL THEN p.nation_code ELSE f.nation_code END,
          CASE WHEN f.participant_id IS NULL THEN p.gender ELSE f.gender END, p.entry_status
        FROM participants p LEFT JOIN filed_team_entries f ON f.event_id=p.event_id AND f.participant_id=p.id
        WHERE p.event_id=NEW.event_id AND (CASE WHEN f.participant_id IS NULL THEN p.team_id ELSE f.team_id END)=NEW.team_id
          AND NOT EXISTS (SELECT 1 FROM current_team_composition_members m WHERE m.event_id=p.event_id AND m.participant_id=p.id);
      END;

      INSERT INTO team_composition_versions(event_id,team_id,revision,source)
        SELECT DISTINCT event_id, team_id, 1, 'MIGRATED_ROSTER' FROM filed_team_entries WHERE team_id IS NOT NULL;

      CREATE TRIGGER open_initial_team_composition AFTER INSERT ON filed_team_entries
      WHEN NEW.team_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM team_composition_versions WHERE event_id=NEW.event_id AND team_id=NEW.team_id)
        AND NOT EXISTS (SELECT 1 FROM current_team_composition_members WHERE event_id=NEW.event_id AND participant_id=NEW.participant_id)
      BEGIN
        INSERT INTO team_composition_versions(event_id,team_id,revision,source,source_result_id)
          VALUES (NEW.event_id,NEW.team_id,1,'FIRST_TEAM_RESULT',NEW.source_result_id);
      END;
    `);
  },
};
