// SPDX-License-Identifier: Apache-2.0
import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';

import {
  competitionSources,
  evidenceSectionQueries,
  tablesOutsideEvidence,
} from '@/main/modules/operational-archives/infra/evidenceSectionQueries';
import { SqliteCompetitionEvidenceSource } from '@/main/modules/operational-archives/infra/SqliteCompetitionEvidenceSource';

import { migratedDatabase, seedChampionship, seedEvent, seedParticipant } from '../../../../helpers/database';

describe('evidence section catalog', () => {
  let database: Database.Database | undefined;
  afterEach(() => database?.close());

  it('classifies every table of the schema as exported or left out', () => {
    database = migratedDatabase();
    const tables = database
      .prepare<[], string>("SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name")
      .pluck()
      .all();
    const exported = new Set(evidenceSectionQueries.map((query) => query.table));
    const outside = Object.keys(tablesOutsideEvidence);
    // A new table fails here until it gets an evidence section or a reason to stay out of the bundle.
    expect(tables.filter((table) => !exported.has(table) && !outside.includes(table))).toEqual([]);
    expect(outside.filter((table) => exported.has(table))).toEqual([]);
    expect([...exported, ...outside].filter((table) => !tables.includes(table))).toEqual([]);
  });

  it('selects production entries through each competition source independently', () => {
    const db = (database = migratedDatabase());
    interface SourceColumn {
      tableName: string;
      columnName: string;
      required: number;
    }
    const sources = db
      .prepare<[], SourceColumn>(
        `
      SELECT t.name AS tableName, c.name AS columnName, c."notnull" AS required
      FROM sqlite_schema AS t JOIN pragma_table_info(t.name) AS c
      WHERE t.type = 'table' AND c.name IN ('competition_id','source_competition_id')
        AND EXISTS (SELECT 1 FROM pragma_table_info(t.name) WHERE name = 'event_id')
      ORDER BY t.name
    `,
      )
      .all();
    // Event records in these tables do not currently select additional competition records.
    const excluded = [
      { table: 'final_control_decisions', column: 'competition_id', nullable: false },
      { table: 'final_results', column: 'source_competition_id', nullable: true },
      { table: 'mixed_team_final_decisions', column: 'competition_id', nullable: false },
      { table: 'qualification_source_assignments', column: 'competition_id', nullable: false },
    ];
    expect([...competitionSources, ...excluded].sort((a, b) => a.table.localeCompare(b.table))).toEqual(
      sources.map(({ tableName, columnName, required }) => ({
        table: tableName,
        column: columnName,
        nullable: required === 0,
      })),
    );
    // Give each table its own competition so another source cannot hide a missing link.
    const links = sources.map(
      ({ tableName, columnName }) => `
      ${tableName}(event_id, ${columnName}) AS (VALUES ('a', '${tableName}'), ('b', 'other'))
    `,
    );
    const entries = sources.map(({ tableName }) => `('${tableName}')`);
    const production = evidenceSectionQueries.find(({ table }) => table === 'production_operation_entries');
    if (!production) throw new Error('Missing production entries');
    const selected = db
      .prepare<{ championshipId: string }, string>(
        `
      WITH events(id, championship_id) AS (VALUES ('a','selected'), ('b','other')),
        ${links.join(',')},
        production_operation_entries(competition_id) AS (VALUES ${entries.join(',')}, ('other'), (NULL))
      ${production.sql}
      ORDER BY competition_id
    `,
      )
      .pluck()
      .all({ championshipId: 'selected' });
    expect(selected).toEqual([
      'archived_result_holds',
      'final_operation_runs',
      'final_recovery_cases',
      'irregular_shot_cases',
      'mixed_team_final_results',
      'qualification_malfunction_cases',
      'results',
      'scoring_decisions',
    ]);
  });

  it('exports the Final decisions, production entries and safety stops of the selected championship only', () => {
    const db = (database = migratedDatabase());
    const recordedAt = '2026-12-02T10:00:00.000Z';
    for (const meet of ['selected', 'other']) {
      const event = 'event-' + meet;
      const competition = 'competition-' + meet;
      seedChampionship(db, { id: meet, name: meet, date: '2026-12-02', venue: 'Range' });
      seedEvent(db, { id: event, championship_id: meet, name: 'Final', event_type: 'AR60', round: 'Final' });
      seedParticipant(db, { id: 'athlete-' + meet, event_id: event, player_name: meet });
      db.prepare(
        `INSERT INTO results(id,event_id,participant_id,player_name,relay_number,total_score,shots_detail,source_competition_id)
         VALUES (?,?,?,'Athlete',1,10,'[10]',?)`,
      ).run('result-' + meet, event, 'athlete-' + meet, competition);
      db.prepare(
        `INSERT INTO final_control_decisions(id,competition_id,event_id,competition_type_id,participant_count,after_shot,
           rank,selected_lane_id,score_snapshot_json,tied_lane_ids_json,resolution,official_name,rule_reference,recorded_at)
         VALUES (?,?,?,'AR60_FINAL',8,12,8,'lane-1','{}','[]','COUNTBACK','Jury','6.17',?)`,
      ).run('decision-' + meet, competition, event, recordedAt);
      db.prepare(
        `INSERT INTO final_control_entries(id,decision_id,entry_type,statement,official_name,recorded_at)
         VALUES (?,?,'VOID','Entered in error','Jury',?)`,
      ).run('void-' + meet, 'decision-' + meet, recordedAt);
      db.prepare(
        `INSERT INTO production_operation_entries(id,competition_id,competition_type_id,round_name,phase,action,
           statement,official_name,recorded_at)
         VALUES (?,?,'AR60_FINAL','Final','INTRODUCTION','ANNOUNCEMENT_NOTE','Note','Announcer',?)`,
      ).run('production-' + meet, competition, recordedAt);
      db.prepare(
        `INSERT INTO range_safety_stop_audit(id,safety_stop_id,operation,target_lane_ids_json,success,reason,
           official_name,occurred_at,recorded_at,lane_outcomes_json)
         VALUES (?,?,'CLEAR','["lane-1"]',1,'Range clear','RO',?,?,'[]')`,
      ).run('audit-' + meet, 'stop-' + meet, recordedAt, recordedAt);
      db.prepare(
        `INSERT INTO range_safety_lane_clearances(id,audit_entry_id,safety_stop_id,lane_id,participant_id,
           participant_name,athlete_confirmation_status,athlete_confirmed_by,firearm_condition,personnel_clear,
           verified_by,verified_at,recorded_at,rule_references_json)
         VALUES (?,?,?,'lane-1',?,'Athlete','CONFIRMED','RO','UNLOADED_SAFETY_FLAG_INSERTED',1,'RO',?,?,'[]')`,
      ).run('clearance-' + meet, 'audit-' + meet, 'stop-' + meet, 'athlete-' + meet, recordedAt, recordedAt);
    }

    const sections = new SqliteCompetitionEvidenceSource(db).collect('selected');
    const ids = (section: string) => sections.find((s) => s.id === section)?.records.map((row) => row.id);
    expect(ids('final-control-decisions')).toEqual(['decision-selected']);
    expect(ids('final-control-entries')).toEqual(['void-selected']);
    expect(ids('production-operation-entries')).toEqual(['production-selected']);
    expect(ids('range-safety-stop-audit')).toEqual(['audit-selected']);
    expect(ids('range-safety-lane-clearances')).toEqual(['clearance-selected']);
  });
});
