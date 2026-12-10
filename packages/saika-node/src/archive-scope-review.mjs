// SPDX-License-Identifier: MIT
import { Buffer } from 'node:buffer';
import { setImmediate } from 'node:timers/promises';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { requireAppointment } from './authority-registry.mjs';
import { ApiError, validateRecord } from './wire.mjs';

// A detached member of a newline-delimited archive must occur as an entire record in the sealed original.
export async function containsArchivedMember(original, bytes) {
  let end = bytes.length;
  if (bytes[end - 1] === 10) end--;
  if (bytes[end - 1] === 13) end--;
  const expected = bytes.subarray(0, end);
  if (!expected.length || expected.includes(10)) return false;
  const line = Buffer.alloc(expected.length + 1);
  let length = 0;
  const matches = () =>
    (length === expected.length || (length === expected.length + 1 && line[length - 1] === 13)) &&
    line.subarray(0, expected.length).equals(expected);
  for (const chunk of original.chunks) {
    for (let offset = 0; offset < chunk.length;) {
      const newline = chunk.indexOf(10, offset);
      const end = newline === -1 ? chunk.length : newline;
      if (length + end - offset <= line.length)
        Buffer.from(chunk.buffer, chunk.byteOffset + offset, end - offset).copy(line, length);
      length += end - offset;
      if (newline === -1) break;
      if (matches()) return true;
      length = 0;
      offset = newline + 1;
    }
    await setImmediate();
  }
  return matches();
}

export class ArchiveScopeReview {
  constructor(db, venues, readOnly) {
    this.db = db;
    this.venues = venues;
    if (!readOnly) {
      db.exec(`CREATE TABLE IF NOT EXISTS archived_scope_holds(
        job TEXT PRIMARY KEY REFERENCES archived_result_inputs(job), workspace TEXT NOT NULL, venue TEXT NOT NULL,
        epoch TEXT NOT NULL, stream TEXT NOT NULL, seq TEXT NOT NULL, event TEXT NOT NULL, digest TEXT NOT NULL, registers TEXT NOT NULL,
        UNIQUE(workspace,venue,epoch,event), UNIQUE(workspace,venue,epoch,stream,seq)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS archived_scope_assignments(
        original TEXT PRIMARY KEY REFERENCES archived_scope_holds(job),
        mapped TEXT NOT NULL UNIQUE REFERENCES archived_result_inputs(job)
      ) STRICT;`);
      for (const table of ['archived_scope_holds', 'archived_scope_assignments'])
        for (const operation of ['UPDATE', 'DELETE'])
          db.exec(`CREATE TRIGGER IF NOT EXISTS preserve_${table}_${operation} BEFORE ${operation} ON ${table}
            BEGIN SELECT RAISE(ABORT,'Immutable archived scope review'); END;`);
    }
    this.available = !!db.prepare("SELECT 1 FROM sqlite_schema WHERE name='archived_scope_holds'").get();
  }

  hold(actor, cmd, origin) {
    const { workspaceId, venueId, sourceEpoch, meetId } = actor;
    if (
      cmd.payload.originKind !== 'OFFLINE_MEDIA' ||
      cmd.payload.scopeReview ||
      origin.workspaceId !== workspaceId ||
      origin.venueId !== venueId ||
      origin.sourceEpoch !== sourceEpoch ||
      origin.meetId !== meetId
    )
      throw new ApiError(409, 'ARCHIVE_RESULT_SCOPE_MISMATCH');
    const registers = [...this.venues.plans.values()]
      .filter((plan) => plan.scope.meetId === meetId && plan.byVenue.get(venueId)?.sourceEpoch === sourceEpoch)
      .map(({ scopeId, scope, registerDigest }) => ({ scopeId, scope, registerDigest }))
      .sort((a, b) => a.scopeId.localeCompare(b.scopeId));
    if (!registers.length || registers.length > 1000) throw new ApiError(409, 'ARCHIVE_SCOPE_REGISTER_LIMIT');
    this.#authorize(actor, registers);
    if (
      this.db
        .prepare(
          `SELECT 1 FROM archived_scope_holds WHERE workspace=? AND venue=? AND epoch=?
        AND (event=? OR (stream=? AND seq=?))`,
        )
        .get(workspaceId, venueId, sourceEpoch, origin.eventId, origin.streamId, origin.captureSeq)
    )
      throw new ApiError(409, 'ARCHIVED_EVENT_ALREADY_RECEIVED');
    this.db
      .prepare(
        'INSERT INTO archived_scope_holds(job,workspace,venue,epoch,stream,seq,event,digest,registers) VALUES(?,?,?,?,?,?,?,?,?)',
      )
      .run(
        cmd.targetId,
        workspaceId,
        venueId,
        sourceEpoch,
        origin.streamId,
        origin.captureSeq,
        origin.eventId,
        origin.eventDigest,
        JSON.stringify(registers),
      );
  }

  #authorize(actor, registers) {
    for (const { scope } of registers)
      requireAppointment(this.db, actor, scope, 'ImportManualEvidence', Date.now(), 'ARCHIVE_IMPORT_MANDATE_REQUIRED');
  }

  get(job) {
    if (!this.available) return;
    return this.db
      .prepare(
        `SELECT h.*, a.mapped, m.scope AS assigned_scope, m.meaning, m.recorder,
        json_extract(CAST(m.source_command AS TEXT),'$.payload.scopeReview.documentDigest') AS document
      FROM archived_scope_holds h LEFT JOIN archived_scope_assignments a ON h.job=a.original
      LEFT JOIN archived_result_inputs m ON m.job=a.mapped WHERE h.job=?`,
      )
      .get(job);
  }

  assign(actor, cmd, plan, sourceEventId) {
    const { scopeReview, sourceArtifactDigest, recordManifestDigest, originKind, evidenceRefs } = cmd.payload;
    const prior = this.get(scopeReview.inputId);
    if (
      !prior ||
      prior.workspace !== actor.workspaceId ||
      prior.venue !== actor.venueId ||
      prior.epoch !== actor.sourceEpoch
    )
      throw new ApiError(404, 'NOT_FOUND');
    const registers = JSON.parse(prior.registers);
    if (!registers.some((r) => r.scopeId === actor.scopeId && r.registerDigest === plan.registerDigest))
      throw new ApiError(409, 'ARCHIVE_RESULT_SCOPE_MISMATCH');
    this.#authorize(actor, registers);
    const input = this.db
      .prepare('SELECT resolution,source_command FROM archived_result_inputs WHERE job=?')
      .get(prior.job);
    if (input.resolution) throw new ApiError(409, 'ARCHIVE_IMPORT_ALREADY_RESOLVED');
    if (
      (sourceEventId && sourceEventId !== prior.event) ||
      originKind !== 'OFFLINE_MEDIA' ||
      sourceArtifactDigest !== parseWireJson(input.source_command).payload.sourceArtifactDigest ||
      !evidenceRefs.some((ref) => ref.kind === 'DOCUMENT' && ref.digest === scopeReview.documentDigest)
    )
      throw new ApiError(409, 'ARCHIVE_SCOPE_REVIEW_MISMATCH');
    const doc = this.venues.blobs.content(
      actor.workspaceId,
      actor.principalId,
      scopeReview.documentDigest,
      plan.scope,
      'application/json',
    );
    if (doc.size > 262144) throw new ApiError(422, 'INVALID_ARCHIVE_SCOPE_REVIEW');
    let review;
    try {
      review = validateRecord('ArchivedScopeAssignment', parseWireJson(Buffer.concat([...doc.chunks])));
    } catch (error) {
      if (
        error instanceof SyntaxError ||
        error instanceof TypeError ||
        error instanceof RangeError ||
        error.code === 'INVALID_RECORD'
      )
        throw new ApiError(422, 'INVALID_ARCHIVE_SCOPE_REVIEW');
      throw error;
    }
    if (
      review.inputId !== prior.job ||
      review.eventId !== prior.event ||
      review.eventDigest !== prior.digest ||
      review.sourceArtifactDigest !== sourceArtifactDigest ||
      review.recordManifestDigest !== recordManifestDigest ||
      review.scopeId !== actor.scopeId ||
      !review.reason.trim()
    )
      throw new ApiError(409, 'ARCHIVE_SCOPE_REVIEW_MISMATCH');
    this.db.prepare('INSERT INTO archived_scope_assignments(original,mapped) VALUES(?,?)').run(prior.job, cmd.targetId);
    return prior;
  }
}
