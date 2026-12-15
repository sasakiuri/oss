// SPDX-License-Identifier: MIT
// @ts-check
// Version 2 declares the tables of every store. Version 1 ledgers gained these tables as each store opened, so
// every statement keeps IF NOT EXISTS, and the columns, receipt sequence and coverage index that version 1 ledgers
// gained over time are added where they are missing. SQLite stores each statement's text from the object name on,
// and archives record its digest: keep the text, including indentation, byte for byte.
import { wireDigest } from '@sasakiuri/saika-protocol/v3-node/wire-digest';

const hasTable = (db, name) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(name));
const hasColumn = (db, table, name) =>
  Boolean(db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name=?').get(table, name));
const immutable = (db, tables, operations, statement) => {
  for (const table of tables) for (const operation of operations) db.exec(statement(table, operation));
};

/** The receipt coverage index key of a scope: its digest with each ID list sorted. */
const scopeKey = (scope) =>
  wireDigest({
    ...scope,
    ...Object.fromEntries(
      ['eventIds', 'cellIds', 'roundIds', 'attemptIds'].map((key) => [key, [...scope[key]].sort()]),
    ),
  });

function up(db) {
  // Meet closeout
  db.exec(`
      CREATE TABLE IF NOT EXISTS meet_closures(workspace TEXT NOT NULL,meet TEXT NOT NULL,record TEXT NOT NULL CHECK(json_valid(record)),
        manifest BLOB NOT NULL,approval TEXT NOT NULL CHECK(json_valid(approval)),PRIMARY KEY(workspace,meet)) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_meet_closure_update BEFORE UPDATE ON meet_closures BEGIN SELECT RAISE(ABORT,'Immutable meet closure'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_meet_closure_delete BEFORE DELETE ON meet_closures BEGIN SELECT RAISE(ABORT,'Immutable meet closure'); END;`);
  // Case receipts
  db.exec(`
      CREATE TABLE IF NOT EXISTS case_receipts (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, meet_id TEXT NOT NULL, owner TEXT NOT NULL,
        receipt_digest TEXT NOT NULL, record TEXT NOT NULL CHECK (json_valid(record)), source_command BLOB, recording_clock TEXT CHECK(recording_clock IS NULL OR json_valid(recording_clock)),
        PRIMARY KEY (workspace, case_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS cases_by_clerk ON case_receipts(workspace, meet_id, owner, case_id);
      CREATE TRIGGER IF NOT EXISTS preserve_case_receipt_update BEFORE UPDATE ON case_receipts
        BEGIN SELECT RAISE(ABORT, 'Immutable case receipt'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_case_receipt_delete BEFORE DELETE ON case_receipts
        BEGIN SELECT RAISE(ABORT, 'Immutable case receipt'); END;
      CREATE TABLE IF NOT EXISTS case_receipt_conflicts (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, receipt_digest TEXT NOT NULL,
        first_seen_at TEXT NOT NULL, incoming_receipt TEXT NOT NULL CHECK (json_valid(incoming_receipt)), source_command BLOB,
        PRIMARY KEY (workspace, case_id, receipt_digest),
        FOREIGN KEY (workspace, case_id) REFERENCES case_receipts (workspace, case_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_case_conflict_update BEFORE UPDATE ON case_receipt_conflicts
        BEGIN SELECT RAISE(ABORT, 'Immutable case receipt conflict'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_case_conflict_delete BEFORE DELETE ON case_receipt_conflicts
        BEGIN SELECT RAISE(ABORT, 'Immutable case receipt conflict'); END;
    `);
  if (!hasColumn(db, 'case_receipts', 'recording_clock'))
    db.exec(
      'ALTER TABLE case_receipts ADD COLUMN recording_clock TEXT CHECK(recording_clock IS NULL OR json_valid(recording_clock))',
    );
  // Evidence holds and uploads
  db.exec(`
      CREATE TABLE IF NOT EXISTS evidence_holds (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL, case_id TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision IN (1,2)), payload_digest TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)), source_command BLOB NOT NULL,
        approval TEXT CHECK(approval IS NULL OR json_valid(approval)),
        PRIMARY KEY(workspace,id,revision)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS holds_by_case ON evidence_holds(workspace,meet,case_id,id);
      CREATE TRIGGER IF NOT EXISTS preserve_hold_update BEFORE UPDATE ON evidence_holds
        BEGIN SELECT RAISE(ABORT,'Immutable evidence hold'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_hold_delete BEFORE DELETE ON evidence_holds
        BEGIN SELECT RAISE(ABORT,'Immutable evidence hold'); END;
      CREATE TABLE IF NOT EXISTS evidence_hold_items (
        workspace TEXT NOT NULL, hold_id TEXT NOT NULL, upload_id TEXT NOT NULL,
        PRIMARY KEY(workspace,hold_id,upload_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS holds_by_upload ON evidence_hold_items(workspace,upload_id,hold_id);
      CREATE VIEW IF NOT EXISTS active_evidence_hold_items AS
        SELECT i.workspace,i.upload_id,i.hold_id FROM evidence_hold_items i
        WHERE NOT EXISTS (SELECT 1 FROM evidence_holds r WHERE r.workspace=i.workspace AND r.id=i.hold_id AND r.revision=2);
    `);
  db.exec(`
      CREATE TABLE IF NOT EXISTS blob_uploads (
        workspace TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        owner TEXT NOT NULL,
        scope TEXT NOT NULL,
        media_type TEXT NOT NULL,
        expected_digest TEXT NOT NULL,
        expected_size INTEGER NOT NULL CHECK(expected_size BETWEEN 0 AND 536870912),
        accepted_offset INTEGER NOT NULL DEFAULT 0 CHECK(accepted_offset BETWEEN 0 AND expected_size),
        expires_at TEXT NOT NULL,
        expires_ms INTEGER NOT NULL,
        state TEXT NOT NULL DEFAULT 'OPEN' CHECK(state IN ('OPEN','VERIFIED','FAILED','CANCELLED')),
        PRIMARY KEY(workspace, upload_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS blob_owner ON blob_uploads(workspace, owner, upload_id);
      CREATE INDEX IF NOT EXISTS verified_blob_digest ON blob_uploads(workspace, owner, expected_digest)
        WHERE state = 'VERIFIED';
      CREATE INDEX IF NOT EXISTS expiring_blob ON blob_uploads(expires_ms) WHERE state = 'OPEN';
      CREATE TABLE IF NOT EXISTS blob_chunks (
        workspace TEXT NOT NULL,
        upload_id TEXT NOT NULL,
        start_byte INTEGER NOT NULL CHECK(start_byte >= 0),
        bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 1048576),
        PRIMARY KEY(workspace, upload_id, start_byte),
        FOREIGN KEY(workspace, upload_id) REFERENCES blob_uploads(workspace, upload_id)
      ) STRICT;
    `);
  // Venue results
  db.exec(`
      CREATE TABLE IF NOT EXISTS venue_result_submissions(
        seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL, scope TEXT NOT NULL,
        venue TEXT NOT NULL, epoch TEXT NOT NULL, entry_digest TEXT NOT NULL, record TEXT NOT NULL,
        source_command BLOB NOT NULL, UNIQUE(workspace,id)) STRICT;
      CREATE INDEX IF NOT EXISTS venue_result_heads ON venue_result_submissions(workspace,meet,scope,venue,seq);
      CREATE INDEX IF NOT EXISTS venue_result_epochs ON venue_result_submissions(workspace,meet,scope,venue,epoch);
      CREATE TABLE IF NOT EXISTS venue_record_keys(node TEXT NOT NULL, epoch TEXT NOT NULL, spki TEXT NOT NULL,
        PRIMARY KEY(node,epoch)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_entry_applications(
        workspace TEXT NOT NULL, decision TEXT NOT NULL, effect TEXT NOT NULL, revision INTEGER NOT NULL,
        submission TEXT NOT NULL, version TEXT NOT NULL, receipt TEXT NOT NULL, instruction TEXT NOT NULL,
        PRIMARY KEY(workspace,decision,effect,revision),
        FOREIGN KEY(workspace,submission) REFERENCES venue_result_submissions(workspace,id)) STRICT;
      CREATE INDEX IF NOT EXISTS venue_entry_order_history ON venue_entry_applications(
        workspace, json_extract(instruction,'$.input.entryId'),
        coalesce(json_extract(instruction,'$.priorDecisions[0].decisionId'),decision),
        coalesce(json_array_length(instruction,'$.priorDecisions'),0) DESC);
      CREATE TABLE IF NOT EXISTS venue_result_versions(workspace TEXT NOT NULL, version TEXT NOT NULL, venue TEXT NOT NULL,
        entry TEXT NOT NULL, reported TEXT NOT NULL, PRIMARY KEY(workspace,version)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_qualification_results(workspace TEXT NOT NULL, version TEXT NOT NULL,
        record TEXT NOT NULL, PRIMARY KEY(workspace,version),
        FOREIGN KEY(workspace,version) REFERENCES venue_result_versions(workspace,version)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_attempt_timetables(
        seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL, scope TEXT NOT NULL, revision TEXT NOT NULL, digest TEXT NOT NULL,
        UNIQUE(workspace,scope,revision)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_attempt_identities(
        workspace TEXT NOT NULL, attempt TEXT NOT NULL, entry TEXT NOT NULL, person TEXT NOT NULL, event TEXT NOT NULL,
        PRIMARY KEY(workspace,attempt)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_result_attempts(
        workspace TEXT NOT NULL, version TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        PRIMARY KEY(workspace,version), FOREIGN KEY(workspace,version) REFERENCES venue_result_versions(workspace,version)) STRICT;
      CREATE TABLE IF NOT EXISTS venue_result_members(workspace TEXT NOT NULL, submission TEXT NOT NULL,
        entry TEXT NOT NULL, version TEXT NOT NULL, PRIMARY KEY(workspace,submission,entry),
        FOREIGN KEY(workspace,submission) REFERENCES venue_result_submissions(workspace,id),
        FOREIGN KEY(workspace,version) REFERENCES venue_result_versions(workspace,version)) STRICT;
    `);
  immutable(
    db,
    [
      'venue_attempt_timetables',
      'venue_attempt_identities',
      'venue_result_attempts',
      'venue_result_submissions',
      'venue_entry_applications',
      'venue_record_keys',
      'venue_result_versions',
      'venue_result_members',
      'venue_qualification_results',
    ],
    ['UPDATE', 'DELETE'],
    (table, mutation) => `CREATE TRIGGER IF NOT EXISTS preserve_${table}_${mutation} BEFORE ${mutation} ON ${table}
        BEGIN SELECT RAISE(ABORT,'Immutable venue result'); END;`,
  );
  // Archived result inputs and their scope review
  db.exec(`
        CREATE TABLE IF NOT EXISTS archived_result_inputs(
          job TEXT PRIMARY KEY,command TEXT NOT NULL,workspace TEXT NOT NULL,scope TEXT NOT NULL,
          venue TEXT NOT NULL,epoch TEXT NOT NULL,register_digest TEXT NOT NULL,recorder TEXT NOT NULL,
          baseline TEXT,decoder TEXT NOT NULL,meaning TEXT NOT NULL,rows TEXT NOT NULL,source_command BLOB NOT NULL,
          resolution TEXT UNIQUE,resolution_decoder TEXT,status TEXT,submission TEXT,cancellation BLOB,reviewer TEXT
        , decode_problem TEXT, equivalence TEXT) STRICT;
        CREATE INDEX IF NOT EXISTS pending_archived_inputs ON archived_result_inputs(workspace,scope,venue,epoch,register_digest)
          WHERE resolution IS NULL;
        CREATE TRIGGER IF NOT EXISTS preserve_archive_input_source BEFORE UPDATE OF job,command,workspace,scope,
          venue,epoch,register_digest,recorder,baseline,decoder,meaning,rows,source_command ON archived_result_inputs
          BEGIN SELECT RAISE(ABORT,'Immutable archive input'); END;
        CREATE TRIGGER IF NOT EXISTS preserve_archive_input_resolution BEFORE UPDATE ON archived_result_inputs
          WHEN OLD.resolution IS NOT NULL OR NEW.resolution IS NULL
          BEGIN SELECT RAISE(ABORT,'Immutable archive interpretation'); END;
        CREATE TRIGGER IF NOT EXISTS preserve_archive_input BEFORE DELETE ON archived_result_inputs
          BEGIN SELECT RAISE(ABORT,'Immutable archive input'); END;
      `);
  if (!hasColumn(db, 'archived_result_inputs', 'decode_problem'))
    db.exec('ALTER TABLE archived_result_inputs ADD COLUMN decode_problem TEXT');
  if (!hasColumn(db, 'archived_result_inputs', 'equivalence'))
    db.exec('ALTER TABLE archived_result_inputs ADD COLUMN equivalence TEXT');
  db.exec(`
      CREATE INDEX IF NOT EXISTS quarantined_archive_sources ON archived_result_inputs(workspace,venue)
        WHERE decode_problem IS NOT NULL;
      CREATE TABLE IF NOT EXISTS archived_source_indexes(job TEXT PRIMARY KEY REFERENCES archived_result_inputs(job), digest TEXT NOT NULL) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_source_index BEFORE UPDATE ON archived_source_indexes
        BEGIN SELECT RAISE(ABORT,'Immutable archive source index'); END;
      CREATE TRIGGER IF NOT EXISTS retain_source_index BEFORE DELETE ON archived_source_indexes
        BEGIN SELECT RAISE(ABORT,'Immutable archive source index'); END;
      CREATE TABLE IF NOT EXISTS archived_source_comparisons(
        command TEXT PRIMARY KEY, job TEXT NOT NULL REFERENCES archived_result_inputs(job), comparison TEXT NOT NULL
      ) STRICT;
      CREATE INDEX IF NOT EXISTS archive_comparison_job ON archived_source_comparisons(job);
      CREATE TRIGGER IF NOT EXISTS preserve_archive_comparison BEFORE UPDATE ON archived_source_comparisons
        BEGIN SELECT RAISE(ABORT,'Immutable archive source comparison'); END;
      CREATE TRIGGER IF NOT EXISTS retain_archive_comparison BEFORE DELETE ON archived_source_comparisons
        BEGIN SELECT RAISE(ABORT,'Immutable archive source comparison'); END;
      CREATE TABLE IF NOT EXISTS archived_capture_interpretations(
        job TEXT PRIMARY KEY REFERENCES archived_result_inputs(job),source_event TEXT NOT NULL,
        previous_interpretation TEXT
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_capture_reading BEFORE UPDATE ON archived_capture_interpretations
        BEGIN SELECT RAISE(ABORT,'Immutable archive interpretation source'); END;
      CREATE TRIGGER IF NOT EXISTS retain_capture_reading BEFORE DELETE ON archived_capture_interpretations
        BEGIN SELECT RAISE(ABORT,'Immutable archive interpretation source'); END;
    `);
  db.exec(`CREATE TABLE IF NOT EXISTS archived_scope_holds(
        job TEXT PRIMARY KEY REFERENCES archived_result_inputs(job), workspace TEXT NOT NULL, venue TEXT NOT NULL,
        epoch TEXT NOT NULL, stream TEXT NOT NULL, seq TEXT NOT NULL, event TEXT NOT NULL, digest TEXT NOT NULL, registers TEXT NOT NULL,
        UNIQUE(workspace,venue,epoch,event), UNIQUE(workspace,venue,epoch,stream,seq)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS archived_scope_assignments(
        original TEXT PRIMARY KEY REFERENCES archived_scope_holds(job),
        mapped TEXT NOT NULL UNIQUE REFERENCES archived_result_inputs(job)
      ) STRICT;`);
  immutable(
    db,
    ['archived_scope_holds', 'archived_scope_assignments'],
    ['UPDATE', 'DELETE'],
    (table, operation) => `CREATE TRIGGER IF NOT EXISTS preserve_${table}_${operation} BEFORE ${operation} ON ${table}
            BEGIN SELECT RAISE(ABORT,'Immutable archived scope review'); END;`,
  );
  // Receipt coverage. Receipts filed before the local sequence get one position each, in filing order.
  if (!hasTable(db, 'local_receipt_sequence'))
    db.exec(`
        CREATE TABLE local_receipt_sequence(seq INTEGER PRIMARY KEY,workspace TEXT NOT NULL,case_id TEXT NOT NULL,
          UNIQUE(workspace,case_id),FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)) STRICT;
        INSERT INTO local_receipt_sequence(workspace,case_id) SELECT workspace,case_id FROM case_receipts ORDER BY rowid;
        CREATE TRIGGER append_local_receipt_seq AFTER INSERT ON case_receipts BEGIN
          INSERT INTO local_receipt_sequence(workspace,case_id) VALUES(NEW.workspace,NEW.case_id); END;
        CREATE TRIGGER preserve_local_receipt_seq_update BEFORE UPDATE ON local_receipt_sequence BEGIN SELECT RAISE(ABORT,'Immutable receipt sequence'); END;
        CREATE TRIGGER preserve_local_receipt_seq_delete BEFORE DELETE ON local_receipt_sequence BEGIN SELECT RAISE(ABORT,'Immutable receipt sequence'); END;`);
  db.exec(`CREATE TABLE IF NOT EXISTS receipt_coverages (
        workspace TEXT NOT NULL,meet TEXT NOT NULL,id TEXT NOT NULL,principal TEXT NOT NULL,
        record TEXT NOT NULL,registration TEXT NOT NULL,approval TEXT NOT NULL,recorded_at TEXT NOT NULL,
        source_command BLOB NOT NULL, PRIMARY KEY(workspace,id)) STRICT;
        CREATE INDEX IF NOT EXISTS receipt_coverage_reader ON receipt_coverages(workspace,meet,principal,id);
        CREATE TRIGGER IF NOT EXISTS preserve_coverage_update BEFORE UPDATE ON receipt_coverages BEGIN SELECT RAISE(ABORT,'Immutable receipt coverage'); END;
        CREATE TRIGGER IF NOT EXISTS preserve_coverage_delete BEFORE DELETE ON receipt_coverages BEGIN SELECT RAISE(ABORT,'Immutable receipt coverage'); END;`);
  db.exec(`CREATE TABLE IF NOT EXISTS receipt_coverage_scopes (
          seq INTEGER PRIMARY KEY, workspace TEXT NOT NULL, scope TEXT NOT NULL, id TEXT NOT NULL,
          UNIQUE(workspace,id), FOREIGN KEY(workspace,id) REFERENCES receipt_coverages(workspace,id)) STRICT;
          CREATE INDEX IF NOT EXISTS receipt_coverage_scope_order ON receipt_coverage_scopes(workspace,scope,seq);`);
  const index = db.prepare('INSERT INTO receipt_coverage_scopes(workspace,scope,id) VALUES(?,?,?)');
  const unindexed = db.prepare(`SELECT c.workspace,c.id,c.record FROM receipt_coverages c
    WHERE NOT EXISTS (SELECT 1 FROM receipt_coverage_scopes s WHERE s.workspace=c.workspace AND s.id=c.id)
    ORDER BY c.rowid`);
  for (const row of unindexed.iterate()) index.run(row.workspace, scopeKey(JSON.parse(row.record).scope), row.id);
  // Case entries
  db.exec(`
        CREATE TABLE IF NOT EXISTS case_entries (
          workspace TEXT NOT NULL, case_id TEXT NOT NULL, entry_id TEXT NOT NULL,
          revision INTEGER NOT NULL CHECK(revision >= 2), case_digest TEXT NOT NULL,
          operation TEXT NOT NULL CHECK(operation IN ('RecordPartySubmission','RecordExternalDecisionEvidence')),
          facts_digest TEXT NOT NULL, record_digest TEXT NOT NULL, record_bytes BLOB NOT NULL, source_command BLOB NOT NULL,
          PRIMARY KEY(workspace,entry_id),
          UNIQUE(workspace,case_id,revision),
          UNIQUE(workspace,case_id,operation,facts_digest),
          FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
        ) STRICT;
        CREATE INDEX IF NOT EXISTS case_entry_content ON case_entries(workspace,record_digest);
        CREATE TRIGGER IF NOT EXISTS preserve_case_entry_update BEFORE UPDATE ON case_entries
          BEGIN SELECT RAISE(ABORT,'Immutable case entry'); END;
        CREATE TRIGGER IF NOT EXISTS preserve_case_entry_delete BEFORE DELETE ON case_entries
          BEGIN SELECT RAISE(ABORT,'Immutable case entry'); END;
      `);
  // Result candidates
  db.exec(`
      CREATE TABLE IF NOT EXISTS candidate_source_heads(
        workspace TEXT NOT NULL,scope TEXT NOT NULL,purpose TEXT NOT NULL,digest TEXT NOT NULL,
        revision INTEGER NOT NULL,PRIMARY KEY(workspace,scope,purpose)) STRICT;
      CREATE TABLE IF NOT EXISTS result_publication_series(
        workspace TEXT NOT NULL,scope TEXT NOT NULL,last_edition INTEGER NOT NULL,publication_revision INTEGER NOT NULL,
        PRIMARY KEY(workspace,scope)) STRICT;
      CREATE TABLE IF NOT EXISTS candidate_reservations(
        job TEXT PRIMARY KEY, command TEXT NOT NULL UNIQUE,workspace TEXT NOT NULL,meet TEXT NOT NULL,
        scope TEXT NOT NULL,scope_digest TEXT NOT NULL,principal TEXT NOT NULL,person TEXT,
        candidate TEXT NOT NULL,publication TEXT NOT NULL,edition INTEGER NOT NULL,
        publication_revision TEXT NOT NULL,dependency_revision TEXT NOT NULL,cut TEXT NOT NULL,
        dependencies TEXT NOT NULL,renderer TEXT NOT NULL,source_command BLOB NOT NULL,
        UNIQUE(workspace,candidate),UNIQUE(workspace,publication),UNIQUE(workspace,scope,edition)) STRICT;
      CREATE TABLE IF NOT EXISTS candidate_job_status(
        job TEXT PRIMARY KEY REFERENCES candidate_reservations(job),state TEXT NOT NULL,revision INTEGER NOT NULL,
        attempt INTEGER NOT NULL,problem TEXT,cancellation BLOB) STRICT;
      CREATE INDEX IF NOT EXISTS candidate_job_queue ON candidate_job_status(state,job);
      CREATE TABLE IF NOT EXISTS candidate_artifact_chunks(
        job TEXT NOT NULL REFERENCES candidate_reservations(job),ordinal INTEGER NOT NULL,bytes BLOB NOT NULL,
        PRIMARY KEY(job,ordinal)) STRICT;
      CREATE TABLE IF NOT EXISTS result_candidates(
        job TEXT PRIMARY KEY REFERENCES candidate_reservations(job),record TEXT NOT NULL) STRICT;
    `);
  immutable(
    db,
    ['candidate_reservations', 'result_candidates'],
    ['UPDATE', 'DELETE'],
    (table, op) => `CREATE TRIGGER IF NOT EXISTS preserve_${table}_${op} BEFORE ${op} ON ${table}
            BEGIN SELECT RAISE(ABORT,'Immutable candidate record'); END;`,
  );
  for (const op of ['INSERT', 'UPDATE', 'DELETE']) {
    const row = op === 'INSERT' ? 'NEW' : 'OLD';
    db.exec(`CREATE TRIGGER IF NOT EXISTS sealed_candidate_chunks_${op} BEFORE ${op} ON candidate_artifact_chunks
          WHEN EXISTS(SELECT 1 FROM result_candidates WHERE job=${row}.job)
          BEGIN SELECT RAISE(ABORT,'Sealed candidate document'); END;`);
  }
  // Final certification and publication
  db.exec(`CREATE TABLE IF NOT EXISTS candidate_approvals(workspace TEXT NOT NULL,scope TEXT NOT NULL,
        id TEXT NOT NULL, candidate TEXT NOT NULL, record TEXT NOT NULL, command BLOB NOT NULL,
        PRIMARY KEY(workspace,id)) STRICT;
        CREATE INDEX IF NOT EXISTS approvals_for_candidate ON candidate_approvals(workspace,candidate);
        CREATE TABLE IF NOT EXISTS final_certifications(workspace TEXT NOT NULL,scope TEXT NOT NULL,id TEXT NOT NULL,
        job TEXT NOT NULL UNIQUE REFERENCES result_candidates(job),record TEXT NOT NULL,authority TEXT NOT NULL,
        command BLOB NOT NULL,PRIMARY KEY(workspace,id)) STRICT;
        CREATE TABLE IF NOT EXISTS publication_postings(workspace TEXT NOT NULL,scope TEXT NOT NULL,id TEXT NOT NULL,
        publication TEXT NOT NULL,record TEXT NOT NULL,PRIMARY KEY(workspace,id),UNIQUE(workspace,publication),
        FOREIGN KEY(workspace,publication) REFERENCES final_certifications(workspace,id)) STRICT;
        CREATE TABLE IF NOT EXISTS result_publication_outbox(workspace TEXT NOT NULL,scope TEXT NOT NULL,
        revision INTEGER NOT NULL,head TEXT NOT NULL,state TEXT NOT NULL,cause TEXT NOT NULL,
        PRIMARY KEY(workspace,scope,revision),FOREIGN KEY(workspace,head) REFERENCES final_certifications(workspace,id)) STRICT;`);
  immutable(
    db,
    ['candidate_approvals', 'final_certifications', 'publication_postings', 'result_publication_outbox'],
    ['UPDATE', 'DELETE'],
    (table, op) => `CREATE TRIGGER IF NOT EXISTS immutable_${table}_${op} BEFORE ${op} ON ${table}
          BEGIN SELECT RAISE(ABORT,'Immutable publication history'); END;`,
  );
  // Fees, technical meetings and scheduled runs
  db.exec(`
      CREATE TABLE IF NOT EXISTS fee_movements(
        workspace TEXT NOT NULL, meet TEXT NOT NULL, case_id TEXT NOT NULL, id TEXT NOT NULL,
        currency TEXT NOT NULL, kind TEXT NOT NULL, minor_units TEXT NOT NULL, payload_digest TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)), source_command BLOB NOT NULL,
        PRIMARY KEY(workspace,id), FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS fees_by_case ON fee_movements(workspace,meet,case_id,id);
      CREATE INDEX IF NOT EXISTS fees_by_currency ON fee_movements(workspace,case_id,currency);
      CREATE TRIGGER IF NOT EXISTS preserve_fee_update BEFORE UPDATE ON fee_movements BEGIN SELECT RAISE(ABORT,'Immutable fee movement'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_fee_delete BEFORE DELETE ON fee_movements BEGIN SELECT RAISE(ABORT,'Immutable fee movement'); END;
    `);
  db.exec(`
      CREATE TABLE IF NOT EXISTS technical_meetings (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL,
        principal TEXT NOT NULL, person TEXT NOT NULL, payload_digest TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)), source_command BLOB NOT NULL,
        PRIMARY KEY(workspace,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS meetings_by_recorder ON technical_meetings(workspace,meet,principal,person,id);
      CREATE INDEX IF NOT EXISTS meetings_by_minutes ON technical_meetings(workspace,meet,json_extract(record,'$.minutesDigest'));
      CREATE TRIGGER IF NOT EXISTS preserve_meeting_update BEFORE UPDATE ON technical_meetings
        BEGIN SELECT RAISE(ABORT,'Immutable technical meeting'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_meeting_delete BEFORE DELETE ON technical_meetings
        BEGIN SELECT RAISE(ABORT,'Immutable technical meeting'); END;`);
  db.exec(`CREATE TABLE IF NOT EXISTS scheduled_runs (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL, owner TEXT NOT NULL, epoch TEXT NOT NULL,
        scope TEXT NOT NULL CHECK(json_valid(scope)), planned TEXT NOT NULL CHECK(json_valid(planned)),
        PRIMARY KEY(workspace,id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS scheduled_run_cancellations (
        workspace TEXT NOT NULL, id TEXT NOT NULL, decision TEXT NOT NULL, command TEXT NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)), PRIMARY KEY(workspace,id),
        FOREIGN KEY(workspace,id) REFERENCES scheduled_runs(workspace,id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS scheduled_run_postponements (
        workspace TEXT NOT NULL, id TEXT NOT NULL, revision INTEGER NOT NULL,
        decision TEXT NOT NULL, command TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        PRIMARY KEY(workspace,id,revision), FOREIGN KEY(workspace,id) REFERENCES scheduled_runs(workspace,id)
      ) STRICT;`);
  db.exec(`CREATE TABLE IF NOT EXISTS scheduled_run_collections (
        workspace TEXT NOT NULL, id TEXT NOT NULL, plan TEXT NOT NULL, revision TEXT NOT NULL,
        case_id TEXT NOT NULL, digest TEXT NOT NULL, boundary_command TEXT NOT NULL REFERENCES commands(id),
        PRIMARY KEY(workspace,id), UNIQUE(workspace,plan), FOREIGN KEY(workspace,id) REFERENCES scheduled_runs(workspace,id)
      ) STRICT`);
  immutable(
    db,
    ['scheduled_runs', 'scheduled_run_cancellations', 'scheduled_run_postponements', 'scheduled_run_collections'],
    ['UPDATE', 'DELETE'],
    (table, op) => `CREATE TRIGGER IF NOT EXISTS preserve_${table}_${op} BEFORE ${op} ON ${table}
            BEGIN SELECT RAISE(ABORT,'Immutable schedule record'); END`,
  );
  // Archived collection seals
  db.exec(`CREATE TABLE IF NOT EXISTS archived_collection_seals (
        workspace TEXT NOT NULL, id TEXT NOT NULL, plan TEXT NOT NULL, segment TEXT NOT NULL,
        venue TEXT NOT NULL, epoch TEXT NOT NULL, scope TEXT NOT NULL, revision INTEGER NOT NULL,
        record TEXT NOT NULL CHECK(json_valid(record)), source_command BLOB NOT NULL,
        PRIMARY KEY(workspace,id), UNIQUE(workspace,plan,segment,revision),
        FOREIGN KEY(workspace,plan) REFERENCES scheduled_run_collections(workspace,plan)
      ) STRICT`);
  immutable(
    db,
    ['archived_collection_seals'],
    ['UPDATE', 'DELETE'],
    (_table, operation) => `CREATE TRIGGER IF NOT EXISTS preserve_archived_collection_seals_${operation}
          BEFORE ${operation} ON archived_collection_seals BEGIN SELECT RAISE(ABORT,'Immutable archived seal'); END`,
  );
  // Schedule proposals, the authority registry, officials' reports and procedures
  db.exec(`
      CREATE TABLE IF NOT EXISTS schedule_proposal_filings(
        workspace TEXT NOT NULL,meet TEXT NOT NULL,id TEXT NOT NULL,principal TEXT NOT NULL,person TEXT NOT NULL,
        digest TEXT NOT NULL,record TEXT NOT NULL CHECK(json_valid(record)),source_command BLOB NOT NULL,
        PRIMARY KEY(workspace,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS schedule_proposals_by_organizer ON schedule_proposal_filings(workspace,meet,principal,person,id);
      CREATE TRIGGER IF NOT EXISTS preserve_schedule_filing_update BEFORE UPDATE ON schedule_proposal_filings
        BEGIN SELECT RAISE(ABORT,'Immutable schedule filing'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_schedule_filing_delete BEFORE DELETE ON schedule_proposal_filings
        BEGIN SELECT RAISE(ABORT,'Immutable schedule filing'); END;`);
  db.exec(`CREATE TABLE IF NOT EXISTS authority_registry (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL,
        version INTEGER NOT NULL CHECK(version >= 0), authority TEXT NOT NULL, principal TEXT NOT NULL,
        operation TEXT NOT NULL, payload_digest TEXT NOT NULL, recorded_at TEXT NOT NULL,
        approval TEXT NOT NULL CHECK(json_valid(approval)), record TEXT NOT NULL CHECK(json_valid(record)), source_command BLOB NOT NULL,
        PRIMARY KEY(workspace,kind,id,version), UNIQUE(workspace,kind,id,payload_digest)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS authority_registry_reader ON authority_registry(workspace,meet,principal,kind,id);
      CREATE INDEX IF NOT EXISTS authority_delegated_appointment ON authority_registry(workspace,meet,json_extract(record,'$.delegateAppointmentId')) WHERE kind='delegations';
      CREATE TRIGGER IF NOT EXISTS preserve_registry_update BEFORE UPDATE ON authority_registry
        BEGIN SELECT RAISE(ABORT,'Immutable authority record'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_registry_delete BEFORE DELETE ON authority_registry
        BEGIN SELECT RAISE(ABORT,'Immutable authority record'); END;`);
  db.exec(`
      CREATE TABLE IF NOT EXISTS officials_reports (
        workspace TEXT NOT NULL, meet TEXT NOT NULL, id TEXT NOT NULL, principal TEXT NOT NULL,
        person TEXT NOT NULL, appointment TEXT NOT NULL, generation TEXT NOT NULL, payload_digest TEXT NOT NULL, artifact_digest TEXT NOT NULL,
        document BLOB NOT NULL, job TEXT NOT NULL, PRIMARY KEY(workspace,id)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS reports_by_author ON officials_reports(workspace,meet,principal,person,appointment,generation,id);
      CREATE TABLE IF NOT EXISTS report_dispatches (
        workspace TEXT NOT NULL, id TEXT NOT NULL, report TEXT NOT NULL, payload_digest TEXT NOT NULL, record TEXT NOT NULL,
        PRIMARY KEY(workspace,id), UNIQUE(workspace,report,payload_digest),
        FOREIGN KEY(workspace,report) REFERENCES officials_reports(workspace,id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_officials_report_update BEFORE UPDATE ON officials_reports BEGIN SELECT RAISE(ABORT,'Immutable report'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_officials_report_delete BEFORE DELETE ON officials_reports BEGIN SELECT RAISE(ABORT,'Immutable report'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_report_dispatch_update BEFORE UPDATE ON report_dispatches BEGIN SELECT RAISE(ABORT,'Immutable dispatch'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_report_dispatch_delete BEFORE DELETE ON report_dispatches BEGIN SELECT RAISE(ABORT,'Immutable dispatch'); END;`);
  db.exec(`
      CREATE TABLE IF NOT EXISTS procedure_records (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, version INTEGER NOT NULL,
        actor TEXT NOT NULL, entered_at TEXT NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        PRIMARY KEY(workspace,kind,id,version), FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS procedure_commands (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, command_id TEXT NOT NULL, person TEXT NOT NULL, principal TEXT NOT NULL,
        recorded_at TEXT NOT NULL, source_command BLOB NOT NULL, PRIMARY KEY(workspace,command_id),
        FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_procedure_command_update BEFORE UPDATE ON procedure_commands BEGIN SELECT RAISE(ABORT,'Immutable procedure command'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_procedure_command_delete BEFORE DELETE ON procedure_commands BEGIN SELECT RAISE(ABORT,'Immutable procedure command'); END;
      CREATE UNIQUE INDEX IF NOT EXISTS office_roster_edition ON procedure_records(workspace,json_extract(record,'$.meetId'),json_extract(record,'$.eventId'),json_extract(record,'$.teamId'),json_extract(record,'$.resultingRevision'))
        WHERE kind='office-roster-dispositions' AND json_extract(record,'$.disposition')='APPROVE_PROSPECTIVE_CHANGE';
      CREATE INDEX IF NOT EXISTS procedure_case_index ON procedure_records(workspace,case_id,kind,id);
      CREATE TABLE IF NOT EXISTS procedure_case_changes (
        workspace TEXT NOT NULL, case_id TEXT NOT NULL, revision INTEGER NOT NULL, record TEXT NOT NULL CHECK(json_valid(record)),
        PRIMARY KEY(workspace,case_id,revision), FOREIGN KEY(workspace,case_id) REFERENCES case_receipts(workspace,case_id)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_procedure_update BEFORE UPDATE ON procedure_records BEGIN SELECT RAISE(ABORT,'Immutable procedure record'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_procedure_delete BEFORE DELETE ON procedure_records BEGIN SELECT RAISE(ABORT,'Immutable procedure record'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_case_change_update BEFORE UPDATE ON procedure_case_changes BEGIN SELECT RAISE(ABORT,'Immutable case revision'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_case_change_delete BEFORE DELETE ON procedure_case_changes BEGIN SELECT RAISE(ABORT,'Immutable case revision'); END;
    `);
  // The venue exchange's transport status and sequence ranges, where a version 1 ledger has the exchange.
  if (hasTable(db, 'venue_transport_status') && !hasColumn(db, 'venue_transport_status', 'last_shutdown'))
    db.exec('ALTER TABLE venue_transport_status ADD COLUMN last_shutdown TEXT');
  if (hasTable(db, 'venue_events') && !hasTable(db, 'venue_ranges'))
    db.exec(`
    CREATE TABLE venue_ranges (
      sender TEXT NOT NULL, epoch TEXT NOT NULL, first_seq INTEGER NOT NULL CHECK(first_seq>0),
      last_seq INTEGER NOT NULL CHECK(last_seq>=first_seq), PRIMARY KEY(sender,epoch,first_seq)
    ) STRICT;
    INSERT INTO venue_ranges SELECT sender,epoch,MIN(seq) AS first_seq,MAX(seq) AS last_seq
      FROM (SELECT sender,epoch,seq,seq-ROW_NUMBER() OVER (PARTITION BY sender,epoch ORDER BY seq) AS run FROM venue_events)
      GROUP BY sender,epoch,run;
    CREATE INDEX venue_range_ends ON venue_ranges(sender,epoch,last_seq);
    CREATE TRIGGER extend_venue_ranges AFTER INSERT ON venue_events BEGIN
      INSERT INTO venue_ranges(sender,epoch,first_seq,last_seq) VALUES(
        NEW.sender,NEW.epoch,
        COALESCE((SELECT first_seq FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND last_seq=NEW.seq-1),NEW.seq),
        COALESCE((SELECT last_seq FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND first_seq=NEW.seq+1),NEW.seq)
      ) ON CONFLICT(sender,epoch,first_seq) DO UPDATE SET last_seq=excluded.last_seq;
      DELETE FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND first_seq=NEW.seq+1;
    END;`);
  // SQLite builds that have written this ledger
  db.exec(`CREATE TABLE IF NOT EXISTS saika_writer_builds (
    revision INTEGER PRIMARY KEY,
    observed_at TEXT NOT NULL,
    runtime TEXT NOT NULL
  ) STRICT`);
}

export const moduleTables = { version: 2, name: 'module tables', up };
