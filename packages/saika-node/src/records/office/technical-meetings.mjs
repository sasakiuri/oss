// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { requireAppointment } from '../../authority-registry.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest, validNewEvidenceTime } from '../../procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';

export class TechnicalMeetings {
  constructor(db, { blobs, clock = () => Date.now() }) {
    this.db = db;
    this.blobs = blobs;
    this.clock = clock;
    this.available = hasTable(db, 'technical_meetings');
  }

  record(principal, { targetId, payload }, bytes) {
    const { workspaceId, meetId, principalId, personId, appointmentId, appointmentGeneration } = principal;
    const { meetingId, scope, minutesDigest, heldAt } = payload;
    if (targetId !== meetingId) throw new ApiError(422, 'MEETING_ID_MISMATCH');
    if (scope.meetId !== meetId) throw new ApiError(403, 'SCOPE_DENIED');
    const ref = resourceRef('technical-meetings', meetingId);
    const digest = authorityPayloadDigest(payload);
    const previous = this.db
      .prepare('SELECT principal,person,payload_digest FROM technical_meetings WHERE workspace=? AND id=?')
      .get(workspaceId, meetingId);
    if (previous) {
      if (previous.principal !== principalId || previous.person !== personId) throw new ApiError(404, 'NOT_FOUND');
      if (previous.payload_digest !== digest) throw new ApiError(409, 'MEETING_ALREADY_RECORDED');
      return ref;
    }
    if (!validNewEvidenceTime(heldAt)) throw new ApiError(422, 'INVALID_RECORD');
    const now = this.clock();
    requireAppointment(this.db, principal, scope, 'RecordTechnicalMeeting', now, 'MEETING_RECORDER_MANDATE_REQUIRED');
    for (const hash of new Set([minutesDigest, ...heldAt.evidenceRefs.map((item) => item.digest)]))
      this.blobs.content(workspaceId, principalId, hash, scope);
    const record = validateRecord('TechnicalMeetingRecord', {
      ...payload,
      recordedByPrincipalId: principalId,
      recordedByPersonId: personId,
      recorderAppointmentId: appointmentId,
      recorderAppointmentGeneration: appointmentGeneration,
      recordedAt: new Date(now).toISOString(),
    });
    this.db
      .prepare(
        'INSERT INTO technical_meetings (workspace,meet,id,principal,person,payload_digest,record,source_command) VALUES (?,?,?,?,?,?,?,?)',
      )
      .run(workspaceId, meetId, meetingId, principalId, personId, digest, JSON.stringify(record), bytes);
    return ref;
  }

  get({ workspaceId, meetId, principalId, personId }, id) {
    const row =
      this.available &&
      this.db
        .prepare(
          'SELECT record FROM technical_meetings WHERE workspace=? AND meet=? AND principal=? AND person=? AND id=?',
        )
        .get(workspaceId, meetId, principalId, personId, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return JSON.parse(row.record);
  }

  list({ workspaceId, meetId, principalId, personId }, after, limit) {
    if (!this.available) return [];
    return this.db
      .prepare(
        'SELECT id FROM technical_meetings WHERE workspace=? AND meet=? AND principal=? AND person=? AND id>? ORDER BY id LIMIT ?',
      )
      .all(workspaceId, meetId, principalId, personId, after ?? '', limit)
      .map((row) => row.id);
  }
}
