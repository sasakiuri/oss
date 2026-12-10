// SPDX-License-Identifier: MIT
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { isDeepStrictEqual } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { ArchiveMapReader } from './archive-map-reader.mjs';
import { ArchiveScopeReview, containsArchivedMember } from './archive-scope-review.mjs';
import { compareArchivedSourceIndexes, verifyFiledSourceIndex } from './archive-source-index.mjs';
import { requireAppointment } from './authority-registry.mjs';
import { authorityPayloadDigest as digest } from './procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from './wire.mjs';

const decoder =
  'sha256:' +
  createHash('sha256')
    .update(readFileSync(new URL(import.meta.url)))
    .update(readFileSync(new URL('./archive-map-worker.mjs', import.meta.url)))
    .update(readFileSync(new URL('./archive-scope-review.mjs', import.meta.url)))
    .digest('hex');
const sheetType = 'application/vnd.saika.venue-results+json';

function check(condition, code, status = 409) {
  if (!condition) throw new ApiError(status, code);
}

function recorder({ principalId, personId, appointmentId, appointmentGeneration }) {
  return { principalId, personId, appointmentId, appointmentGeneration, recordedAt: new Date().toISOString() };
}

export class ArchivedResultInputs {
  constructor(db, venues, readOnly, quarantineLimits = { perVenue: 256, total: 1024 }) {
    if (
      !Number.isSafeInteger(quarantineLimits?.perVenue) ||
      !Number.isSafeInteger(quarantineLimits?.total) ||
      quarantineLimits.perVenue < 1 ||
      quarantineLimits.total < quarantineLimits.perVenue
    )
      throw new Error('Specify positive archive quarantine limits for a venue and the whole Node.');
    this.db = db;
    this.reader = new ArchiveMapReader();
    this.venues = venues;
    this.quarantineLimits = quarantineLimits;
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
    if (
      !readOnly &&
      !db.prepare("SELECT 1 FROM pragma_table_info('archived_result_inputs') WHERE name='equivalence'").get()
    )
      db.exec('ALTER TABLE archived_result_inputs ADD COLUMN equivalence TEXT');
    if (!readOnly)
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
    this.indexFor = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archived_source_indexes'")
      .get()
      ? db.prepare('SELECT digest FROM archived_source_indexes WHERE job=?')
      : null;
    this.comparisonFor = db
      .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='archived_source_comparisons'")
      .get()
      ? db.prepare('SELECT comparison FROM archived_source_comparisons WHERE job=? ORDER BY rowid DESC LIMIT 1')
      : null;
    this.scopeReview = new ArchiveScopeReview(db, venues, readOnly);
    this.hasCaptureReadings = !!db
      .prepare("SELECT 1 FROM sqlite_schema WHERE name='archived_capture_interpretations'")
      .get();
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
    const original = content(sourceArtifactDigest);
    check(original.size > 0, 'ARCHIVED_RESULT_ORIGINAL_REQUIRED', 422);
    return { original, plan, venue, file: content(recordManifestDigest, sheetType) };
  }

  async prepare(actor, cmd) {
    let sourceIndexDigest;
    const decoded = await this.reader.readSource(actor.venueId, () => {
      const { original, file, plan } = this.#sources(actor, cmd);
      if (!file.size || file.size > 262144) return { issue: 'ARCHIVE_MAP_SIZE_LIMIT' };
      const bytes = Buffer.concat([...file.chunks]);
      check(
        'sha256:' + createHash('sha256').update(bytes).digest('hex') === cmd.payload.recordManifestDigest,
        'STORAGE_FAULT',
        503,
      );
      return {
        bytes,
        verifyIndex: async () => {
          sourceIndexDigest = await verifyFiledSourceIndex(this.venues, actor, plan.scope, cmd.payload);
        },
        verifyMember: async () => {
          check(await containsArchivedMember(original, bytes), 'ARCHIVE_MEMBER_NOT_IN_ORIGINAL', 422);
        },
      };
    });
    return { ...decoded, sourceIndexDigest };
  }

  import(actor, cmd, bytes, { map, issue, sourceEventId, unassigned, sourceIndexDigest }) {
    const { workspaceId, meetId, scopeId, venueId, sourceEpoch } = actor;
    const { importId, sourceArtifactDigest } = cmd.payload;
    const { plan, venue } = this.#sources(actor, cmd);
    const { record, current, ruleStatus } = this.venues.currentHead(actor, plan, venue);
    if (unassigned) {
      this.#insertPending(actor, cmd, bytes, plan.registerDigest, record?.submissionId ?? null, digest(null), []);
      this.scopeReview.hold(actor, cmd, unassigned);
      this.#recordCapture(actor, cmd, unassigned.eventId);
      return resourceRef('jobs', importId);
    }
    if (issue) {
      const counts = this.db
        .prepare(
          `SELECT count(*) AS total, count(*) FILTER (WHERE workspace=? AND venue=?) AS source
           FROM archived_result_inputs WHERE decode_problem IS NOT NULL`,
        )
        .get(workspaceId, venueId);
      if (counts.total >= this.quarantineLimits.total)
        throw new ApiError(
          507,
          'ARCHIVE_NODE_QUARANTINE_LIMIT',
          'The Node has reached its limit for unreadable archive receipts. Retain the source document and review the existing receipts.',
        );
      if (counts.source >= this.quarantineLimits.perVenue)
        throw new ApiError(
          507,
          'ARCHIVE_VENUE_QUARANTINE_LIMIT',
          'This venue has reached its limit for unreadable archive receipts. Retain the source document and review the existing receipts.',
        );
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
    this.#insertPending(actor, cmd, bytes, plan.registerDigest, record?.submissionId ?? null, meaning, rows);
    if (cmd.payload.scopeReview) {
      const prior = this.scopeReview.assign(actor, cmd, plan, sourceEventId);
      const resolution = this.resolve(prior.job, 'CHANGED_MEANING', null);
      this.db
        .prepare('INSERT INTO archived_capture_interpretations(job,source_event,previous_interpretation) VALUES(?,?,?)')
        .run(importId, prior.event, resolution);
    }
    if (sourceEventId && !cmd.payload.scopeReview) this.#recordCapture(actor, cmd, sourceEventId);
    if (sourceIndexDigest) {
      // A new delivery can carry unchanged file bytes after an origin reset. Hold subsequent indexes for comparison.
      if (
        !matchesEdition ||
        this.db
          .prepare(
            'SELECT 1 FROM archived_source_indexes s JOIN archived_result_inputs i ON i.job=s.job WHERE i.workspace=? AND i.scope=? AND i.venue=? AND i.epoch=? AND i.submission=? LIMIT 1',
          )
          .get(workspaceId, scopeId, venueId, sourceEpoch, record?.submissionId ?? null)
      )
        equivalent = false;
      this.db.prepare('INSERT INTO archived_source_indexes(job,digest) VALUES(?,?)').run(importId, sourceIndexDigest);
    }
    if (equivalent) this.resolve(importId, 'SAME_MEANING', record.submissionId);
    return resourceRef('jobs', importId);
  }

  #recordCapture(actor, cmd, sourceEventId) {
    const { workspaceId, scopeId, venueId, sourceEpoch } = actor;
    const { importId, sourceArtifactDigest } = cmd.payload;
    // Older editions retained the command and original bytes even when this format was unknown.
    const previous = this.db
      .prepare(
        `SELECT coalesce(resolution, job) AS id FROM archived_result_inputs
        WHERE workspace=? AND scope=? AND venue=? AND epoch=? AND job<>?
          AND json_extract(CAST(source_command AS TEXT),'$.payload.recordManifestDigest')=?
          AND json_extract(CAST(source_command AS TEXT),'$.payload.sourceArtifactDigest')=?
        ORDER BY rowid DESC LIMIT 1`,
      )
      .get(
        workspaceId,
        scopeId,
        venueId,
        sourceEpoch,
        importId,
        cmd.payload.recordManifestDigest,
        sourceArtifactDigest,
      );
    this.db
      .prepare('INSERT INTO archived_capture_interpretations(job,source_event,previous_interpretation) VALUES(?,?,?)')
      .run(importId, sourceEventId, previous?.id ?? null);
  }

  #insertPending(actor, cmd, bytes, registerDigest, submission, meaning, rows) {
    const { workspaceId, scopeId, venueId, sourceEpoch } = actor;
    this.db
      .prepare(
        'INSERT INTO archived_result_inputs(job,command,workspace,scope,venue,epoch,register_digest,recorder,baseline,decoder,meaning,rows,source_command) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(
        cmd.targetId,
        cmd.commandId,
        workspaceId,
        scopeId,
        venueId,
        sourceEpoch,
        registerDigest,
        JSON.stringify(recorder(actor)),
        submission,
        decoder,
        meaning,
        JSON.stringify(rows),
        bytes,
      );
  }

  resolve(job, status, submission, cancellation = null, reviewer = null) {
    const resolution = randomUUID();
    this.db
      .prepare(
        'UPDATE archived_result_inputs SET resolution=?,resolution_decoder=?,status=?,submission=?,cancellation=?,reviewer=? WHERE job=? AND resolution IS NULL',
      )
      .run(resolution, decoder, status, submission, cancellation, reviewer && JSON.stringify(reviewer), job);
    return resolution;
  }

  filed(record, entries) {
    const plan = this.venues.plans.get(record.scopeId);
    if (!isDeepStrictEqual(record.ruleDependencies, plan.basis)) return;
    const pending = this.db
      .prepare(
        `SELECT job,rows FROM archived_result_inputs WHERE resolution IS NULL AND json_array_length(rows)>0 AND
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

  #pending(workspace, scope) {
    if (!this.available) return [];
    const shared = this.scopeReview.available
      ? ` OR EXISTS(
        SELECT 1 FROM archived_scope_holds h,json_each(h.registers) r
        WHERE h.job=a.job AND json_extract(r.value,'$.scopeId')=$scope)`
      : '';
    return this.db
      .prepare(
        `SELECT a.job,a.venue FROM archived_result_inputs a
      WHERE a.workspace=$workspace AND a.resolution IS NULL AND (a.scope=$scope${shared})`,
      )
      .iterate({ workspace, scope });
  }

  pendingVenues(workspace, scope) {
    return new Set(Array.from(this.#pending(workspace, scope), (r) => r.venue));
  }

  assertResolved(workspace, scope) {
    const [pending] = this.#pending(workspace, scope);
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
    const hold = this.scopeReview.get(row.job);
    const withdrawal = row.cancellation && parseWireJson(row.cancellation).payload;
    const comparison = this.comparisonFor?.get(row.job);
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
      ...(comparison && { sourceRecordComparison: JSON.parse(comparison.comparison) }),
      ...(row.equivalence && { equivalenceReview: JSON.parse(row.equivalence).receipt }),
      ...(hold && {
        unassignedSource: {
          streamId: hold.stream,
          captureSeq: hold.seq,
          eventDigest: hold.digest,
          candidateScopeIds: JSON.parse(hold.registers).map((r) => r.scopeId),
          assignment: hold.mapped
            ? {
                inputId: hold.mapped,
                scopeId: hold.assigned_scope,
                documentDigest: hold.document,
                recorder: JSON.parse(hold.recorder),
              }
            : null,
        },
      }),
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
    const source = this.hasCaptureReadings
      ? this.db
          .prepare('SELECT source_event,previous_interpretation FROM archived_capture_interpretations WHERE job=?')
          .get(row.job)
      : undefined;
    const hold = this.scopeReview.get(row.job);
    return validateRecord('Interpretation', {
      interpretationId: id,
      eventId: source?.source_event ?? row.job,
      decoderDigest: final ? row.resolution_decoder : row.decoder,
      status: final ? row.status : 'PENDING',
      meaningDigest:
        final && !row.cancellation && !row.decode_problem
          ? row.equivalence
            ? JSON.parse(row.equivalence).meaningDigest
            : (hold?.meaning ?? row.meaning)
          : null,
      affectedScopeIds: hold
        ? final
          ? [hold.assigned_scope]
          : JSON.parse(hold.registers).map((r) => r.scopeId)
        : [row.scope],
      supersedesInterpretationId: final ? row.job : (source?.previous_interpretation ?? null),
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

  #checkDuplicate(actor, row, reference, submissionId, electronicReissue = false) {
    const paired = this.owned(actor, 'jobs', reference.inputId);
    const source = parseWireJson(row.source_command).payload;
    const other = parseWireJson(paired.source_command).payload;
    check(
      reference.submissionId === submissionId &&
        paired.submission === submissionId &&
        reference.sourceDigest === other.sourceArtifactDigest &&
        (electronicReissue
          ? source.originKind === 'OFFLINE_MEDIA' && other.originKind === 'OFFLINE_MEDIA'
          : source.originKind !== other.originKind) &&
        ['PAPER', 'OFFLINE_MEDIA'].includes(source.originKind) &&
        ['PAPER', 'OFFLINE_MEDIA'].includes(other.originKind) &&
        paired.register_digest === row.register_digest &&
        ['SAME_MEANING', 'CHANGED_MEANING'].includes(paired.status),
      'ARCHIVE_DUPLICATE_NOT_VERIFIED',
    );
    const scope = this.venues.plans.get(row.scope).scope;
    const comparison = compareArchivedSourceIndexes(
      this.venues,
      paired,
      row,
      scope,
      this.indexFor?.get(paired.job)?.digest,
      this.indexFor?.get(row.job)?.digest,
    );
    check(comparison || reference.sourceDigest !== source.sourceArtifactDigest, 'ARCHIVE_DUPLICATE_NOT_VERIFIED');
    if (comparison && comparison.outcome !== 'SAME_RECORDS') return { meaningDigest: null, comparison };
    const pairedRows = new Map(JSON.parse(paired.rows).map((r) => [r.entryId, r]));
    const expectedRows = JSON.parse(row.rows);
    if (electronicReissue) check(expectedRows.length === pairedRows.size, 'ARCHIVE_DUPLICATE_NOT_VERIFIED');
    for (const expected of expectedRows) {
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
    return { meaningDigest: paired.meaning, comparison };
  }

  reviewEquivalence(actor, cmd) {
    const { equivalenceReview: review, ...input } = cmd.payload;
    const row = this.owned(actor, 'jobs', input.importId);
    check(!this.scopeReview.get(row.job), 'ARCHIVE_SCOPE_REVIEW_REQUIRED');
    const plan = this.venues.plans.get(row.scope);
    requireAppointment(
      this.db,
      actor,
      plan.scope,
      'ImportManualEvidence',
      Date.now(),
      'ARCHIVE_IMPORT_MANDATE_REQUIRED',
    );
    check(!row.resolution, 'ARCHIVE_IMPORT_ALREADY_RESOLVED');
    check(
      cmd.targetId === row.job && isDeepStrictEqual(input, parseWireJson(row.source_command).payload),
      'ARCHIVE_IMPORT_ID_CONFLICT',
    );
    check(review.reason.trim(), 'ARCHIVE_COMPARISON_REASON_REQUIRED', 422);
    const { record, current, ruleStatus } = this.venues.currentHead(actor, plan, plan.byVenue.get(actor.venueId));
    check(
      record &&
        current &&
        ruleStatus === 'MATCHED' &&
        plan.registerDigest === row.register_digest &&
        row.baseline === record.submissionId,
      'ARCHIVE_REVIEW_REQUIRES_FILED_SOURCE',
    );
    const { meaningDigest, comparison } = this.#checkDuplicate(actor, row, review.reference, record.submissionId, true);
    if (comparison) {
      this.db
        .prepare('INSERT INTO archived_source_comparisons(command,job,comparison) VALUES(?,?,?)')
        .run(cmd.commandId, row.job, JSON.stringify(comparison));
      if (comparison.outcome !== 'SAME_RECORDS') return resourceRef('jobs', row.job);
    }
    const receipt = { commandId: cmd.commandId, review, recorder: recorder(actor) };
    this.db
      .prepare(
        "UPDATE archived_result_inputs SET resolution=?,resolution_decoder=?,status='SAME_MEANING',submission=?,equivalence=? WHERE job=? AND resolution IS NULL",
      )
      .run(randomUUID(), decoder, record.submissionId, JSON.stringify({ meaningDigest, receipt }), row.job);
    return resourceRef('jobs', row.job);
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
    check(!this.scopeReview.get(row.job), 'ARCHIVE_SCOPE_REVIEW_REQUIRED');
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
    if (cmd.payload.duplicateOf) {
      const { comparison } = this.#checkDuplicate(actor, row, cmd.payload.duplicateOf, record.submissionId);
      check(!comparison || comparison.outcome === 'SAME_RECORDS', 'ARCHIVE_DUPLICATE_NOT_VERIFIED');
    } else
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
