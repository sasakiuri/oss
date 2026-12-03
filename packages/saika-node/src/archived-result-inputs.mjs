// SPDX-License-Identifier: MIT
import { ArchiveMapReader } from './archive-map-reader.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { requireAppointment } from './authority-registry.mjs';
import { authorityPayloadDigest as digest } from './procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

const decoder =
  'sha256:' +
  createHash('sha256')
    .update(readFileSync(new URL(import.meta.url)))
    .update(readFileSync(new URL('./archive-map-worker.mjs', import.meta.url)))
    .digest('hex');
const sheetType = 'application/vnd.saika.venue-results+json';

function check(condition, code, status = 409) {
  if (!condition) throw new ApiError(status, code);
}

function recorder({ principalId, personId, appointmentId, appointmentGeneration }) {
  return { principalId, personId, appointmentId, appointmentGeneration, recordedAt: new Date().toISOString() };
}

export class ArchivedResultInputs {
  constructor(db, venues, readOnly) {
    this.db = db;
    this.reader = new ArchiveMapReader();
    this.venues = venues;
    if (!readOnly)
      db.exec(`
        CREATE TABLE IF NOT EXISTS archived_result_inputs(
          job TEXT PRIMARY KEY,command TEXT NOT NULL,workspace TEXT NOT NULL,scope TEXT NOT NULL,
          venue TEXT NOT NULL,epoch TEXT NOT NULL,register_digest TEXT NOT NULL,recorder TEXT NOT NULL,
          baseline TEXT,decoder TEXT NOT NULL,meaning TEXT NOT NULL,rows TEXT NOT NULL,source_command BLOB NOT NULL,
          resolution TEXT UNIQUE,resolution_decoder TEXT,status TEXT,submission TEXT,cancellation BLOB,reviewer TEXT
        ) STRICT;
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
    if (
      !readOnly &&
      !db.prepare("SELECT 1 FROM pragma_table_info('archived_result_inputs') WHERE name='decode_problem'").get()
    )
      db.exec('ALTER TABLE archived_result_inputs ADD COLUMN decode_problem TEXT');
    this.available = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='archived_result_inputs'").get();
  }

  #sources(actor, cmd) {
    const { workspaceId, scopeId, venueId, principalId } = actor;
    const { importId, originKind, sourceArtifactDigest, recordManifestDigest, evidenceRefs } = cmd.payload;
    check(
      this.venues.assigned(actor, scopeId) && actor.permission === 'venue-result-submitter',
      'VENUE_ASSIGNMENT_REQUIRED',
      403,
    );
    const plan = this.venues.plans.get(scopeId),
      venue = plan.byVenue.get(venueId);
    requireAppointment(
      this.db,
      actor,
      plan.scope,
      'ImportManualEvidence',
      Date.now(),
      'ARCHIVE_IMPORT_MANDATE_REQUIRED',
    );
    check(
      cmd.targetId === importId &&
        !this.db.prepare('SELECT 1 FROM archived_result_inputs WHERE job=? OR resolution=?').get(importId, importId),
      'ARCHIVE_IMPORT_ID_CONFLICT',
    );
    check(
      ['PAPER', 'OFFLINE_MEDIA'].includes(originKind) && sourceArtifactDigest !== recordManifestDigest,
      'ARCHIVED_RESULT_FILES_REQUIRED',
      422,
    );
    const content = (hash, type) => this.venues.blobs.content(workspaceId, principalId, hash, plan.scope, type);
    for (const ref of evidenceRefs) content(ref.digest);
    check(content(sourceArtifactDigest).size > 0, 'ARCHIVED_RESULT_ORIGINAL_REQUIRED', 422);
    return { plan, venue, file: content(recordManifestDigest, sheetType) };
  }

  async prepare(actor, cmd) {
    const { file } = this.#sources(actor, cmd);
    if (!file.size || file.size > 262144) return { issue: 'ARCHIVE_MAP_SIZE_LIMIT' };
    const bytes = Buffer.concat([...file.chunks]);
    check(
      'sha256:' + createHash('sha256').update(bytes).digest('hex') === cmd.payload.recordManifestDigest,
      'STORAGE_FAULT',
      503,
    );
    return this.reader.read(bytes, actor.venueId);
  }

  import(actor, cmd, bytes, { map, issue }) {
    const { workspaceId, meetId, scopeId, venueId, sourceEpoch } = actor;
    const { importId, sourceArtifactDigest } = cmd.payload;
    const { plan, venue } = this.#sources(actor, cmd);
    const { record, current, ruleStatus } = this.venues.currentHead(actor, plan, venue);
    if (issue) {
      const problem = {
        code: issue,
        message:
          'The supplied document map was quarantined. Check the original and file a corrected map with a new import ID.',
        retryable: false,
        correlationId: cmd.commandId,
      };
      this.db
        .prepare(
          `INSERT INTO archived_result_inputs(job,command,workspace,scope,venue,epoch,register_digest,recorder,baseline,decoder,meaning,rows,source_command,resolution,resolution_decoder,status,decode_problem)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,'[]',?,?,?,'QUARANTINED',?)`,
        )
        .run(
          importId,
          cmd.commandId,
          workspaceId,
          scopeId,
          venueId,
          sourceEpoch,
          plan.registerDigest,
          JSON.stringify(recorder(actor)),
          record?.submissionId ?? null,
          decoder,
          digest(null),
          bytes,
          randomUUID(),
          decoder,
          JSON.stringify(problem),
        );
      // Preserve the original rejection contract and the independently readable quarantine receipt.
      const error = new ApiError(422, 'INVALID_ARCHIVE_RESULT_MAP', problem.message);
      error.commitState = true;
      throw error;
    }
    check(
      map.workspaceId === workspaceId &&
        map.meetId === meetId &&
        map.scopeId === scopeId &&
        map.venueId === venueId &&
        map.sourceEpoch === sourceEpoch &&
        map.registerDigest === plan.registerDigest,
      'ARCHIVE_RESULT_SCOPE_MISMATCH',
    );
    check(!record || (current && ruleStatus === 'MATCHED'), 'ARCHIVE_RESULT_REGISTER_CHANGED');
    const matchesEdition =
      record &&
      map.submissionId === record.submissionId &&
      map.sourceRevision === record.sourceRevision &&
      map.previousSubmissionId === record.previousSubmissionId;
    check(
      matchesEdition ||
        (map.previousSubmissionId === (record?.submissionId ?? null) &&
          BigInt(map.sourceRevision) === BigInt(record?.sourceRevision ?? 0) + 1n &&
          map.submissionId !== record?.submissionId),
      'ARCHIVE_RESULT_LINEAGE_CHANGED',
    );
    check(
      new Set(map.entries.map((r) => r.entryId)).size === map.entries.length &&
        new Set(map.entries.map((r) => r.resultRevisionId)).size === map.entries.length &&
        map.entries.every((r) => venue.entries.has(r.entryId)),
      'INVALID_ARCHIVE_RESULT_ENTRIES',
      422,
    );
    const rows = map.entries.filter((row) => row.qualification?.sourceDigest === sourceArtifactDigest);
    check(
      rows.length && rows.every((row) => row.reportedResult.trim() && !row.issuedOrder && !row.decisionApplication),
      'ARCHIVE_RESULT_MAPPING_REQUIRED',
      422,
    );
    const lookup = this.db.prepare(`SELECT v.venue,v.entry,v.reported,q.record AS qualification
      FROM venue_result_versions v LEFT JOIN venue_qualification_results q USING(workspace,version)
      WHERE v.workspace=? AND v.version=?`);
    const member = this.db.prepare(`SELECT m.version,v.reported,q.record AS qualification FROM venue_result_members m
      JOIN venue_result_versions v USING(workspace,version) LEFT JOIN venue_qualification_results q USING(workspace,version)
      WHERE m.workspace=? AND m.submission=? AND m.entry=?`);
    let equivalent = Boolean(record);
    for (const row of rows) {
      const version = lookup.get(workspaceId, row.resultRevisionId);
      if (version)
        check(
          version.entry === row.entryId &&
            version.venue === venueId &&
            version.reported === row.reportedResult &&
            version.qualification &&
            isDeepStrictEqual(JSON.parse(version.qualification), row.qualification),
          'RESULT_VERSION_CONFLICT',
        );
      const prior = record && member.get(workspaceId, record.submissionId, row.entryId);
      const same =
        prior?.reported === row.reportedResult &&
        prior.qualification &&
        isDeepStrictEqual(JSON.parse(prior.qualification), row.qualification);
      check(!matchesEdition || (same && prior.version === row.resultRevisionId), 'ARCHIVE_FILED_EDITION_CONFLICT');
      if (!same || row.qualification.status === 'UNINTERPRETED') equivalent = false;
    }
    // The upload ledger has verified and sealed these bytes. Retain their identity with the mapping and command.
    const meaning = digest(
      rows
        .map(({ entryId, reportedResult, qualification }) => ({ entryId, reportedResult, qualification }))
        .sort((a, b) => a.entryId.localeCompare(b.entryId)),
    );
    this.db
      .prepare(
        'INSERT INTO archived_result_inputs(job,command,workspace,scope,venue,epoch,register_digest,recorder,baseline,decoder,meaning,rows,source_command) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        importId,
        cmd.commandId,
        workspaceId,
        scopeId,
        venueId,
        sourceEpoch,
        plan.registerDigest,
        JSON.stringify(recorder(actor)),
        record?.submissionId ?? null,
        decoder,
        meaning,
        JSON.stringify(rows),
        bytes,
      );
    if (equivalent) this.resolve(importId, 'SAME_MEANING', record.submissionId);
    return resourceRef('jobs', importId);
  }

  resolve(job, status, submission, cancellation = null, reviewer = null) {
    this.db
      .prepare(
        'UPDATE archived_result_inputs SET resolution=?,resolution_decoder=?,status=?,submission=?,cancellation=?,reviewer=? WHERE job=? AND resolution IS NULL',
      )
      .run(randomUUID(), decoder, status, submission, cancellation, reviewer && JSON.stringify(reviewer), job);
  }

  filed(record, entries) {
    const plan = this.venues.plans.get(record.scopeId);
    if (!isDeepStrictEqual(record.ruleDependencies, plan.basis)) return;
    const pending = this.db
      .prepare(
        `SELECT job,rows FROM archived_result_inputs WHERE resolution IS NULL AND
      workspace=? AND scope=? AND venue=? AND epoch=? AND register_digest=?`,
      )
      .iterate(record.workspaceId, record.scopeId, record.venueId, record.sourceEpoch, plan.registerDigest);
    const matches = [];
    for (const row of pending) {
      if (
        JSON.parse(row.rows).every((expected) => {
          const actual = entries.get(expected.entryId);
          return (
            actual &&
            actual.qualification?.status !== 'UNINTERPRETED' &&
            actual.reportedResult === expected.reportedResult &&
            isDeepStrictEqual(actual.qualification, expected.qualification)
          );
        })
      )
        matches.push(row.job);
    }
    for (const job of matches) this.resolve(job, 'CHANGED_MEANING', record.submissionId);
  }

  pendingVenues(workspace, scope) {
    if (!this.available) return new Set();
    return new Set(
      this.db
        .prepare(
          'SELECT DISTINCT venue FROM archived_result_inputs WHERE workspace=? AND scope=? AND resolution IS NULL',
        )
        .all(workspace, scope)
        .map((r) => r.venue),
    );
  }

  assertResolved(workspace, scope) {
    if (!this.available) return;
    const pending = this.db
      .prepare(
        'SELECT job,venue FROM archived_result_inputs WHERE workspace=? AND scope=? AND resolution IS NULL LIMIT 1',
      )
      .get(workspace, scope);
    if (pending)
      throw new ApiError(
        409,
        'ARCHIVED_RESULT_INPUT_PENDING',
        'Venue ' + pending.venue + ' must reconcile archived input ' + pending.job,
      );
  }

  owned(actor, kind, id) {
    check(
      this.available && actor.permission === 'venue-result-submitter' && this.venues.assigned(actor, actor.scopeId),
      'NOT_FOUND',
      404,
    );
    const condition = kind === 'interpretations' ? '(job=? OR resolution=?)' : 'job=?';
    const row = this.db
      .prepare(
        'SELECT * FROM archived_result_inputs WHERE workspace=? AND scope=? AND venue=? AND epoch=? AND ' + condition,
      )
      .get(
        actor.workspaceId,
        actor.scopeId,
        actor.venueId,
        actor.sourceEpoch,
        id,
        ...(kind === 'interpretations' ? [id] : []),
      );
    check(row, 'NOT_FOUND', 404);
    return row;
  }

  get(actor, kind, id) {
    const row = this.owned(actor, kind, id);
    return kind === 'jobs' ? this.job(row) : this.interpretation(row, id);
  }

  receipt(actor, id) {
    const row = this.owned(actor, 'jobs', id);
    const { sourceArtifactDigest, recordManifestDigest, originKind } = parseWireJson(row.source_command).payload;
    const withdrawal = row.cancellation && parseWireJson(row.cancellation).payload;
    return validateRecord('ArchivedInputReceipt', {
      workspaceId: row.workspace,
      meetId: actor.meetId,
      scopeId: row.scope,
      venueId: row.venue,
      sourceEpoch: row.epoch,
      sourceArtifactDigest,
      recordManifestDigest,
      originKind,
      entryIds: JSON.parse(row.rows).map((r) => r.entryId),
      filedAtIntake: row.baseline,
      resolvedBySubmissionId: row.submission,
      receivedBy: JSON.parse(row.recorder),
      withdrawal: withdrawal
        ? {
            reason: withdrawal.reason,
            recorder: JSON.parse(row.reviewer),
            ...(withdrawal.duplicateOf && { duplicateOf: withdrawal.duplicateOf }),
          }
        : null,
      job: this.job(row),
      interpretation: this.interpretation(row, row.resolution ?? row.job),
    });
  }

  job(row) {
    return validateRecord('JobRecord', {
      jobId: row.job,
      commandId: row.command,
      state: row.decode_problem ? 'FAILED' : row.cancellation ? 'CANCELLED' : row.resolution ? 'SUCCEEDED' : 'RUNNING',
      inputDigest: digest(parseWireJson(row.source_command).payload),
      bundleDigest: row.decoder,
      resultRef: resourceRef('interpretations', row.resolution ?? row.job),
      problem: row.decode_problem ? JSON.parse(row.decode_problem) : null,
      attempt: '1',
    });
  }

  interpretation(row, id) {
    const final = id === row.resolution;
    return validateRecord('Interpretation', {
      interpretationId: id,
      eventId: row.job,
      decoderDigest: final ? row.resolution_decoder : row.decoder,
      status: final ? row.status : 'PENDING',
      meaningDigest: final && !row.cancellation && !row.decode_problem ? row.meaning : null,
      affectedScopeIds: [row.scope],
      supersedesInterpretationId: final ? row.job : null,
    });
  }

  list(actor, kind, after, limit) {
    if (!this.available || !this.venues.assigned(actor, actor.scopeId)) return [];
    const selector =
      kind === 'interpretations'
        ? 'SELECT job AS id,workspace,scope,venue,epoch FROM archived_result_inputs UNION ALL SELECT resolution AS id,workspace,scope,venue,epoch FROM archived_result_inputs WHERE resolution IS NOT NULL'
        : 'SELECT job AS id,workspace,scope,venue,epoch FROM archived_result_inputs';
    return this.db
      .prepare(
        'SELECT id FROM (' +
          selector +
          ') WHERE workspace=? AND scope=? AND venue=? AND epoch=? AND id>? ORDER BY id LIMIT ?',
      )
      .all(actor.workspaceId, actor.scopeId, actor.venueId, actor.sourceEpoch, after ?? '', limit)
      .map((r) => r.id);
  }

  #checkDuplicate(actor, row, reference, submissionId) {
    const paired = this.owned(actor, 'jobs', reference.inputId);
    const source = parseWireJson(row.source_command).payload;
    const other = parseWireJson(paired.source_command).payload;
    check(
      reference.submissionId === submissionId &&
        paired.submission === submissionId &&
        reference.sourceDigest === other.sourceArtifactDigest &&
        reference.sourceDigest !== source.sourceArtifactDigest &&
        source.originKind !== other.originKind &&
        ['PAPER', 'OFFLINE_MEDIA'].includes(source.originKind) &&
        ['PAPER', 'OFFLINE_MEDIA'].includes(other.originKind) &&
        paired.register_digest === row.register_digest &&
        ['SAME_MEANING', 'CHANGED_MEANING'].includes(paired.status),
      'ARCHIVE_DUPLICATE_NOT_VERIFIED',
    );
    const pairedRows = new Map(JSON.parse(paired.rows).map((r) => [r.entryId, r]));
    for (const expected of JSON.parse(row.rows)) {
      const otherRow = pairedRows.get(expected.entryId);
      const filed = this.venues.entry(actor, submissionId, expected.entryId).result;
      const qualification = { ...expected.qualification, sourceDigest: reference.sourceDigest };
      check(
        expected.qualification.sourceDigest === source.sourceArtifactDigest &&
          expected.qualification.status !== 'UNINTERPRETED' &&
          otherRow?.reportedResult === expected.reportedResult &&
          filed?.reportedResult === expected.reportedResult &&
          isDeepStrictEqual(otherRow.qualification, qualification) &&
          isDeepStrictEqual(filed.qualification, qualification),
        'ARCHIVE_DUPLICATE_NOT_VERIFIED',
      );
    }
  }

  cancel(actor, cmd, bytes) {
    const row = this.owned(actor, 'jobs', cmd.payload.jobId);
    requireAppointment(
      this.db,
      actor,
      this.venues.plans.get(row.scope).scope,
      'ImportManualEvidence',
      Date.now(),
      'ARCHIVE_IMPORT_MANDATE_REQUIRED',
    );
    const owner = JSON.parse(row.recorder);
    check(
      actor.principalId === owner.principalId && actor.personId === owner.personId,
      'ARCHIVE_IMPORT_OWNER_REQUIRED',
      403,
    );
    check(cmd.targetId === row.job, 'ARCHIVE_IMPORT_ID_CONFLICT');
    check(cmd.payload.reason.trim(), 'ARCHIVE_WITHDRAWAL_REASON_REQUIRED', 422);
    const plan = this.venues.plans.get(row.scope);
    requireAppointment(this.db, actor, plan.scope, 'CancelJob', Date.now(), 'ARCHIVE_REVIEW_MANDATE_REQUIRED');
    check(!row.resolution && cmd.payload.expectedJobRevision === '1', 'ARCHIVE_IMPORT_ALREADY_RESOLVED');
    const { record, current, ruleStatus } = this.venues.currentHead(actor, plan, plan.byVenue.get(actor.venueId));
    const hash = parseWireJson(row.source_command).payload.sourceArtifactDigest;
    check(
      current && ruleStatus === 'MATCHED' && plan.registerDigest === row.register_digest,
      'ARCHIVE_REVIEW_REQUIRES_FILED_SOURCE',
    );
    if (cmd.payload.duplicateOf) this.#checkDuplicate(actor, row, cmd.payload.duplicateOf, record.submissionId);
    else
      check(
        record.submissionId !== row.baseline &&
          JSON.parse(row.rows).every((r) => {
            const qualified = this.venues.entry(actor, record.submissionId, r.entryId).result?.qualification;
            return qualified && qualified.status !== 'UNINTERPRETED' && qualified.sourceDigest === hash;
          }),
        'ARCHIVE_REVIEW_REQUIRES_FILED_SOURCE',
      );
    this.resolve(row.job, 'QUARANTINED', record.submissionId, bytes, recorder(actor));
    return resourceRef('jobs', row.job);
  }
}
