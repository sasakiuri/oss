// SPDX-License-Identifier: MIT
export interface EvidenceSectionQuery {
  readonly id: string;
  readonly sql: string;
}

const championshipRows = 'championship_id = @championshipId';
const eventIds = `SELECT id FROM events WHERE ${championshipRows}`;
const eventRows = `event_id IN (${eventIds})`;
const runtimeCompetitionIds = `
  SELECT source_competition_id FROM results WHERE ${eventRows} AND source_competition_id IS NOT NULL
  UNION SELECT source_competition_id FROM scoring_decisions WHERE ${eventRows} AND source_competition_id IS NOT NULL
  UNION SELECT source_competition_id FROM mixed_team_final_results WHERE ${eventRows}
  UNION SELECT competition_id FROM final_operation_runs WHERE ${eventRows}
  UNION SELECT competition_id FROM final_recovery_cases WHERE ${eventRows}
  UNION SELECT competition_id FROM archived_result_holds WHERE ${eventRows}
  UNION SELECT competition_id FROM irregular_shot_cases WHERE ${eventRows}
  UNION SELECT competition_id FROM qualification_malfunction_cases WHERE ${eventRows}
`;
const competitionRows = `competition_id IN (${runtimeCompetitionIds})`;
const eventScope = `scope_type = 'EVENT' AND scope_id IN (${eventIds})`;
const eventOrCompetitionScope = `${eventScope} OR scope_type = 'COMPETITION' AND scope_id IN (${runtimeCompetitionIds})`;
const examinationCaseIds = `SELECT case_id FROM target_examination_scope_links WHERE ${eventOrCompetitionScope}`;
const interruptionCaseIds = `SELECT case_id FROM range_interruption_scope_links WHERE ${eventOrCompetitionScope}`;

// Table and column names come from this catalog. The selected championship is bound by the caller.
function section(table: string, where: string, id = table.replaceAll('_', '-')): EvidenceSectionQuery {
  return { id, sql: `SELECT * FROM ${table} WHERE ${where}` };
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
  {
    id: 'results-book-pdf-proofs',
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
  section('protest_cases', eventScope),
  section('protest_entries', children('case_id', 'protest_cases', eventScope)),
  section('target_examination_cases', `id IN (${examinationCaseIds})`),
  section('target_examination_scope_links', `case_id IN (${examinationCaseIds})`),
  section('target_examination_evidence', `case_id IN (${examinationCaseIds})`),
  section('target_examination_entries', `case_id IN (${examinationCaseIds})`),
  section('range_interruption_cases', `id IN (${interruptionCaseIds})`),
  section('range_interruption_scope_links', `case_id IN (${interruptionCaseIds})`),
  section('range_interruption_entries', `case_id IN (${interruptionCaseIds})`),
  section('adjudication_cases', eventOrCompetitionScope),
  section('adjudication_case_entries', adjudicationCaseChildren),
  section('adjudication_case_links', adjudicationCaseChildren),
  section('mqtt_competition_shot_observations', competitionRows, 'mqtt-shot-observations'),
  section('mqtt_firing_command_boundaries', competitionRows),
  section('mqtt_firing_window_violations', competitionRows),
  section('mqtt_shot_observation_evidence', competitionRows),
  section('relay_readiness_entries', competitionRows),
  section('range_interruption_command_batches', competitionRows),
];
