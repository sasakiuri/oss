// SPDX-License-Identifier: Apache-2.0
export interface EvidenceSectionQuery {
  readonly id: string;
  /** The table the section's records come from. */
  readonly table: string;
  readonly sql: string;
}

const championshipRows = 'championship_id = @championshipId';
const eventIds = `SELECT id FROM events WHERE ${championshipRows}`;
const eventRows = `event_id IN (${eventIds})`;
export const competitionSources = [
  { table: 'results', column: 'source_competition_id', nullable: true },
  { table: 'scoring_decisions', column: 'source_competition_id', nullable: true },
  { table: 'mixed_team_final_results', column: 'source_competition_id', nullable: false },
  { table: 'final_operation_runs', column: 'competition_id', nullable: false },
  { table: 'final_recovery_cases', column: 'competition_id', nullable: false },
  { table: 'archived_result_holds', column: 'competition_id', nullable: false },
  { table: 'irregular_shot_cases', column: 'competition_id', nullable: false },
  { table: 'qualification_malfunction_cases', column: 'competition_id', nullable: false },
] as const;
const runtimeCompetitionIds = competitionSources
  .map(({ table, column, nullable }) => {
    const present = nullable ? ` AND ${column} IS NOT NULL` : '';
    return `SELECT ${column} FROM ${table} WHERE ${eventRows}${present}`;
  })
  .join('\n  UNION ');
const competitionRows = `competition_id IN (${runtimeCompetitionIds})`;
const eventScope = `scope_type = 'EVENT' AND scope_id IN (${eventIds})`;
const eventOrCompetitionScope = `${eventScope} OR scope_type = 'COMPETITION' AND scope_id IN (${runtimeCompetitionIds})`;
const examinationCaseIds = `SELECT case_id FROM target_examination_scope_links WHERE ${eventOrCompetitionScope}`;
const interruptionCaseIds = `SELECT case_id FROM range_interruption_scope_links WHERE ${eventOrCompetitionScope}`;
const interruptionCaseRows = `case_id IN (${interruptionCaseIds})`;
// A range safety stop is not bound to one competition; it belongs to a championship through the athletes it cleared.
const safetyStopIds = `SELECT safety_stop_id FROM range_safety_lane_clearances WHERE participant_id IN (SELECT id FROM participants WHERE ${eventRows})`;

// Table and column names come from this catalog. The selected championship is bound by the caller.
function section(table: string, where: string, id = table.replaceAll('_', '-')): EvidenceSectionQuery {
  return { id, table, sql: `SELECT * FROM ${table} WHERE ${where}` };
}

function children(foreignKey: string, parent: string, parentRows: string): string {
  return `${foreignKey} IN (SELECT id FROM ${parent} WHERE ${parentRows})`;
}

const DIRECT_EVENT_TABLES = [
  'participants',
  'participant_roster_imports',
  'filed_team_entries',
  'filed_qualification_entry_statuses',
  'qualification_source_assignments',
  'team_composition_versions',
  'team_composition_members',
  'team_roster_requests',
  'approved_team_rosters',
  'firing_point_assignments',
  'results',
  'final_results',
  'mixed_team_final_results',
  'scoring_decisions',
  'result_verification_checks',
  'result_list_approval_entries',
  'result_publication_entries',
  'result_notice_records',
  'result_notice_files',
  'publication_review_policies',
  'final_result_declarations',
  'final_placement_review_entries',
  'final_placing_return_branches',
  'est_backup_verification_runs',
  'est_backup_sources',
  'range_incident_reports',
  'start_list_versions',
  'final_recovery_cases',
  'irregular_shot_cases',
  'qualification_malfunction_cases',
  'final_control_decisions',
  'mixed_team_final_decisions',
] as const;

const athleteIdentityChildren = children('athlete_identity_id', 'athlete_identities', championshipRows);
const resultsBookChildren = children('book_id', 'results_book_versions', championshipRows);
const irregularCaseChildren = children('case_id', 'irregular_shot_cases', eventRows);
const finalRunChildren = children('run_id', 'final_operation_runs', eventRows);
const finalRecoveryChildren = children('case_id', 'final_recovery_cases', eventRows);
const malfunctionCaseChildren = children('case_id', 'qualification_malfunction_cases', eventRows);
const adjudicationCaseChildren = children('case_id', 'adjudication_cases', eventOrCompetitionScope);

export const evidenceSectionQueries: readonly EvidenceSectionQuery[] = [
  section('registration_originals', championshipRows),
  section('observation_reviews', competitionRows),
  section('pending_observation_originals', competitionRows),
  section(
    'archived_result_holds',
    `${eventRows} AND subject_id LIKE 'conflict:%'`,
    'archived-original-conflict-filings',
  ),
  section('archived_result_holds', `${eventRows} AND subject_id LIKE 'pending:%'`, 'pending-original-filings'),
  section('equipment_registry_entries', championshipRows),
  section('final_recovery_firing_runs', competitionRows),
  section('final_recovery_firing_evidence', children('run_id', 'final_recovery_firing_runs', competitionRows)),
  section('reserve_lane_transfers', competitionRows),
  section('reserve_lane_transfer_events', children('transfer_id', 'reserve_lane_transfers', competitionRows)),
  section('score_corrections', eventRows),
  section('score_correction_withdrawals', children('application_id', 'score_corrections', eventRows)),
  section('malfunction_score_applications', eventRows),
  section('malfunction_score_withdrawals', children('application_id', 'malfunction_score_applications', eventRows)),
  section('championships', 'id = @championshipId', 'championship'),
  section('events', championshipRows),
  section('athlete_identities', championshipRows),
  section('athlete_identity_link_entries', athleteIdentityChildren),
  section('athlete_sanction_decisions', athleteIdentityChildren),
  section('est_inspection_plans', championshipRows),
  section('est_inspection_entries', children('plan_id', 'est_inspection_plans', championshipRows)),
  section('post_competition_equipment_checks', championshipRows),
  section(
    'post_competition_equipment_check_entries',
    children('check_id', 'post_competition_equipment_checks', championshipRows),
  ),
  section('championship_official_entries', championshipRows),
  section('record_claims', championshipRows),
  section('record_claim_entries', children('claim_id', 'record_claims', championshipRows)),
  section('results_book_reservations', championshipRows),
  section('results_book_versions', championshipRows),
  section('results_book_signatures', resultsBookChildren),
  section('results_book_finalizations', resultsBookChildren),
  section('results_book_exports', resultsBookChildren),
  section('results_book_withdrawals', resultsBookChildren),
  section('results_book_correction_notices', resultsBookChildren),
  section('results_book_awards', resultsBookChildren),
  section('results_book_reference_editions', resultsBookChildren),
  section('results_book_transfers', children('export_id', 'results_book_exports', resultsBookChildren)),
  {
    id: 'results-book-pdf-proofs',
    table: 'results_book_pdf_proofs',
    sql: `SELECT book_id, sha256, renderer_digest, public_projection, length(pdf) AS size_bytes, official_name, statement, prepared_at, review_saved_at FROM results_book_pdf_proofs WHERE ${resultsBookChildren}`,
  },
  ...DIRECT_EVENT_TABLES.map((table) => section(table, eventRows)),
  section('range_incident_report_entries', children('report_id', 'range_incident_reports', eventRows)),
  section('start_list_entries', children('version_id', 'start_list_versions', eventRows)),
  section('irregular_shot_evidence', irregularCaseChildren),
  section('irregular_shot_case_entries', irregularCaseChildren),
  section('final_operation_runs', eventRows),
  section('final_operation_entries', finalRunChildren),
  section('final_operation_shoot_off_shots', finalRunChildren),
  section('final_recovery_allowance_subjects', finalRecoveryChildren),
  section('final_recovery_entries', finalRecoveryChildren),
  section('qualification_malfunction_entries', malfunctionCaseChildren),
  section('qualification_malfunction_score_sheets', malfunctionCaseChildren),
  section('final_control_entries', children('decision_id', 'final_control_decisions', eventRows)),
  section('mixed_team_final_entries', children('decision_id', 'mixed_team_final_decisions', eventRows)),
  section('mixed_team_timeout_sessions', competitionRows),
  section('mixed_team_timeout_entries', children('timeout_id', 'mixed_team_timeout_sessions', competitionRows)),
  section('protest_cases', eventScope),
  section('protest_entries', children('case_id', 'protest_cases', eventScope)),
  section('target_examination_cases', `id IN (${examinationCaseIds})`),
  section('target_examination_scope_links', `case_id IN (${examinationCaseIds})`),
  section('target_examination_evidence', `case_id IN (${examinationCaseIds})`),
  section('target_examination_entries', `case_id IN (${examinationCaseIds})`),
  section('est_complaint_target_examination_links', `target_examination_case_id IN (${examinationCaseIds})`),
  section('range_interruption_cases', `id IN (${interruptionCaseIds})`),
  section('range_interruption_scope_links', interruptionCaseRows),
  section('range_interruption_entries', interruptionCaseRows),
  section('target_recovery_assessments', interruptionCaseRows),
  section('qualification_timed_target_recovery_decisions', interruptionCaseRows),
  section('qualification_recovery_executions', interruptionCaseRows),
  section(
    'qualification_recovery_execution_events',
    `run_id IN (SELECT run_id FROM qualification_recovery_executions WHERE ${interruptionCaseRows})`,
  ),
  section('qualification_recovery_settlement_requests', interruptionCaseRows),
  section(
    'qualification_recovery_settlement_events',
    `settlement_id IN (SELECT settlement_id FROM qualification_recovery_settlement_requests WHERE ${interruptionCaseRows})`,
  ),
  section('adjudication_cases', eventOrCompetitionScope),
  section('adjudication_case_entries', adjudicationCaseChildren),
  section('adjudication_case_links', adjudicationCaseChildren),
  section('mqtt_competition_shot_observations', competitionRows, 'mqtt-shot-observations'),
  section('mqtt_firing_command_boundaries', competitionRows),
  section('mqtt_firing_window_violations', competitionRows),
  section('mqtt_shot_observation_evidence', competitionRows),
  section('relay_readiness_entries', competitionRows),
  section('relay_athlete_lifecycle_entries', competitionRows),
  section('production_operation_entries', competitionRows),
  section('range_safety_stop_audit', `safety_stop_id IN (${safetyStopIds})`),
  section('range_safety_lane_clearances', `safety_stop_id IN (${safetyStopIds})`),
  section('range_interruption_command_batches', competitionRows),
];

/**
 * The tables a competition evidence bundle leaves out, each with the reason. Every table of the schema is read by a
 * section above or listed here.
 */
export const tablesOutsideEvidence: Readonly<Record<string, string>> = {
  app_settings: 'Application settings.',
  backup_capture_readiness_settings: 'Operational setting.',
  est_backup_capture_plans: 'Capture setup of an event; the retained EST backup sources are exported.',
  est_inspection_start_settings: 'Operational setting.',
  evidence_file_contents: 'Original bytes; the bundle attaches the files of the exported examination evidence.',
  evidence_files: 'File metadata; the bundle attaches the files of the exported examination evidence.',
  lane_state: 'Live Lane state, rebuilt from MQTT.',
  mqtt_retained_messages: 'Retained MQTT messages, a transport cache.',
  operational_setting_templates: 'Setting templates.',
  operator_access_audit: 'Sign-in audit of the Director installation, not of a championship.',
  operator_access_settings: 'Operational setting.',
  operator_accounts: 'Operator accounts and their password hashes.',
  outdoor_elimination_plans: 'Planning projection of an event; the start lists and results are exported.',
  outdoor_elimination_plan_entries: 'Planning projection of an event; the start lists and results are exported.',
  relay_readiness_start_settings: 'Operational setting.',
  schema_meta: 'Database schema version.',
  sqlite_sequence: 'SQLite bookkeeping.',
  squadding_draws: 'Draw working record; the start list versions it produced are exported.',
  squadding_draw_entries: 'Draw working record; the start list versions it produced are exported.',
  vista_competition_sources: 'Vista transport state.',
};
