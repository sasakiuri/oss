// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { requireAppointment } from '../../authority-registry.mjs';
import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest, containsScope } from '../../procedure-validation.mjs';
import { ApiError, resourceRef, validateRecord } from '../../wire.mjs';

export class ScheduleProposals {
  constructor(db, { blobs, clock = () => Date.now() }) {
    this.db = db;
    this.blobs = blobs;
    this.clock = clock;
    this.available = hasTable(db, 'schedule_proposal_filings');
  }

  record(actor, { targetId, payload }, bytes) {
    const { workspaceId, meetId, principalId, personId, appointmentId, appointmentGeneration } = actor;
    const {
      proposalId,
      expectedScheduleRevision,
      changeDigest,
      affectedScope,
      changeReason,
      afterTechnicalMeeting,
      evidenceRefs,
    } = payload;
    if (proposalId !== targetId || !changeReason.trim()) throw new ApiError(422, 'INVALID_SCHEDULE_PROPOSAL');
    if (affectedScope.meetId !== meetId) throw new ApiError(403, 'SCOPE_DENIED');
    const digest = authorityPayloadDigest(payload);
    const previous = this.db
      .prepare('SELECT digest,principal,person FROM schedule_proposal_filings WHERE workspace=? AND id=?')
      .get(workspaceId, proposalId);
    const ref = resourceRef('schedule-proposals', proposalId);
    if (previous) {
      if (previous.principal !== principalId || previous.person !== personId) throw new ApiError(404, 'NOT_FOUND');
      if (previous.digest !== digest) throw new ApiError(409, 'SCHEDULE_PROPOSAL_ALREADY_FILED');
      return ref;
    }
    const now = this.clock();
    const mandate = requireAppointment(
      this.db,
      actor,
      affectedScope,
      'ProposeScheduleChange',
      now,
      'ORGANIZER_MANDATE_REQUIRED',
    );
    if (mandate.role !== 'ORGANIZER') throw new ApiError(403, 'ORGANIZER_MANDATE_REQUIRED');
    for (const hash of new Set([changeDigest, ...evidenceRefs.map((e) => e.digest)]))
      this.blobs.content(workspaceId, principalId, hash, affectedScope);
    // A proposal may cite a copy of independently recorded minutes already in its author's custody.
    const matchingScopes = this.db.prepare(`SELECT json_extract(record,'$.scope') AS scope FROM technical_meetings
      WHERE workspace=? AND meet=? AND json_extract(record,'$.minutesDigest')=?`);
    const minutes = [];
    for (const hash of new Set(evidenceRefs.map((e) => e.digest))) {
      for (const row of matchingScopes.iterate(workspaceId, meetId, hash)) {
        if (containsScope(JSON.parse(row.scope), affectedScope)) {
          minutes.push(hash);
          break;
        }
      }
    }
    const record = validateRecord('ScheduleProposal', {
      proposalId,
      scheduleRevision: expectedScheduleRevision,
      changeDigest,
      affectedScope,
      state: 'DRAFT',
      decisionId: null,
      noticeIds: [],
      filing: {
        changeReason,
        ...(payload.affectedRecipientRefs && { affectedRecipientRefs: payload.affectedRecipientRefs }),
        reportedAfterTechnicalMeeting: afterTechnicalMeeting,
        evidenceRefs,
        citedMinutesAtFiling: minutes,
        filedAt: new Date(now).toISOString(),
        filedByPrincipalId: principalId,
        filedByPersonId: personId,
        appointmentId,
        appointmentGeneration,
      },
    });
    this.db
      .prepare(
        'INSERT INTO schedule_proposal_filings(workspace,meet,id,principal,person,digest,record,source_command) VALUES(?,?,?,?,?,?,?,?)',
      )
      .run(workspaceId, meetId, proposalId, principalId, personId, digest, JSON.stringify(record), bytes);
    return ref;
  }

  get({ workspaceId, meetId, principalId, personId }, id) {
    const row =
      this.available &&
      this.db
        .prepare(
          'SELECT record FROM schedule_proposal_filings WHERE workspace=? AND meet=? AND principal=? AND person=? AND id=?',
        )
        .get(workspaceId, meetId, principalId, personId, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND');
    return JSON.parse(row.record);
  }

  list({ workspaceId, meetId, principalId, personId }, after, limit) {
    if (!this.available) return [];
    return this.db
      .prepare(
        'SELECT id FROM schedule_proposal_filings WHERE workspace=? AND meet=? AND principal=? AND person=? AND id>? ORDER BY id LIMIT ?',
      )
      .all(workspaceId, meetId, principalId, personId, after ?? '', limit)
      .map((r) => r.id);
  }
}
