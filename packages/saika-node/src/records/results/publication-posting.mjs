// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';

import { requireAppointment } from '../../authority-registry.mjs';
import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { resolvePostingProcedure } from '../../rule-manifest.mjs';
import { requireValue as requireFact, resourceRef, validateRecord } from '../../wire.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

import { parseReservedCut } from './candidate-input.mjs';

// Preserve the fractional precision of the observed UTC instant when adding whole seconds.
export function postingDeadline(fact, deadline) {
  if (!fact.occurredAt || fact.uncertaintyMs !== '0' || deadline.boundary === 'OFFICIAL_REVIEW') return null;
  const whole = utcInstantKey(fact.occurredAt).split('.');
  const end = BigInt(Date.parse(whole[0] + 'Z')) + BigInt(deadline.durationSeconds) * 1000n;
  if (end > 253402300799000n) return null;
  return new Date(Number(end)).toISOString().slice(0, 19) + (whole[1] ? '.' + whole[1] : '') + 'Z';
}

function evidenceFile(blobs, actor, scope, hash) {
  const file = blobs.content(actor.workspaceId, actor.principalId, hash, scope);
  const check = createHash('sha256');
  for (const chunk of file.chunks) check.update(chunk);
  requireFact('sha256:' + check.digest('hex') === hash, 'STORAGE_FAULT', 503);
}

function currentBulletin(db, actor) {
  return db
    .prepare(
      `SELECT f.id,f.record,r.cut,c.record AS candidate,e.state FROM result_publication_series s
      JOIN result_publication_outbox e ON e.workspace=s.workspace AND e.scope=s.scope AND e.revision=s.publication_revision
      JOIN final_certifications f ON f.workspace=e.workspace AND f.id=e.head
      JOIN candidate_reservations r ON r.job=f.job JOIN result_candidates c ON c.job=f.job
      WHERE s.workspace=? AND s.scope=? AND json_extract(f.record,'$.publicationPurpose')='PRELIMINARY_RESULTS'`,
    )
    .get(actor.workspaceId, actor.scopeId);
}

export function recordPublicationPosting({ db, venueResults, blobs }, actor, command) {
  const { notice, postingAuthorityAppointmentId } = command.payload;
  const plan = venueResults.plans.get(actor.scopeId);
  const now = Date.now();
  requireFact(plan && actor.appointmentId === postingAuthorityAppointmentId, 'POSTING_MANDATE_INACTIVE', 403);
  const appointment = requireAppointment(db, actor, plan.scope, command.operation, now, 'POSTING_MANDATE_INACTIVE');
  requireFact(
    [notice.noticeId, notice.publicationId].includes(command.targetId) &&
      notice.purpose === 'OFFICIAL_POSTING' &&
      notice.publicationPurpose === 'PRELIMINARY_RESULTS' &&
      notice.caseId === null &&
      notice.decisionId === null &&
      !notice.postingEntry,
    'POSTING_REFERENCE_MISMATCH',
  );
  const bulletin = currentBulletin(db, actor);
  requireFact(bulletin?.id === notice.publicationId && bulletin.state === 'CURRENT', 'POSTING_EDITION_CHANGED');
  const candidate = JSON.parse(bulletin.candidate),
    issued = JSON.parse(bulletin.record);
  requireFact(notice.servedContentDigest === candidate.artifacts[0].digest, 'POSTING_DOCUMENT_CHANGED');
  const terms = resolvePostingProcedure(db, actor.workspaceId, plan.scope, plan.basis);
  requireFact(
    terms &&
      parseReservedCut(bulletin.cut).procedure.ruleBasisDigest === digest(plan.basis) &&
      terms.notice.allowedChannels.includes(notice.channel) &&
      terms.deadline.policyId === notice.legalTriggerPolicyId,
    'POSTING_POLICY_MISMATCH',
  );
  const fact = notice.fact;
  const actual = fact.occurredAt && utcInstantKey(fact.occurredAt);
  const received = utcInstantKey(new Date(now).toISOString());
  requireFact(
    actual &&
      actual >= utcInstantKey(issued.publishedAt) &&
      actual <= utcInstantKey(fact.recordedAt) &&
      utcInstantKey(fact.recordedAt) <= received,
    'POSTING_TIME_INVALID',
  );
  requireFact(
    ['OFFICIAL_ATTESTATION', 'DOCUMENT', 'RECEIPT'].includes(fact.basis) &&
      fact.evidenceRefs.some(
        (ref) => ['NOTICE_PROOF', 'SIGNED_MINUTES'].includes(ref.kind) && ref.digest !== notice.servedContentDigest,
      ),
    'OFFICIAL_POSTING_PROOF_REQUIRED',
  );
  for (const ref of fact.evidenceRefs) evidenceFile(blobs, actor, plan.scope, ref.digest);
  const { noticeId, ...facts } = notice;
  const collision = db
    .prepare(
      `SELECT 1 FROM publication_postings WHERE workspace=? AND id=? AND publication<>?
    UNION ALL SELECT 1 FROM procedure_records WHERE workspace=? AND kind='notices' AND id=? LIMIT 1`,
    )
    .get(actor.workspaceId, noticeId, issued.publicationId, actor.workspaceId, noticeId);
  requireFact(!collision, 'NOTICE_ID_CONFLICT');
  const prior = db
    .prepare('SELECT record FROM publication_postings WHERE workspace=? AND publication=?')
    .get(actor.workspaceId, issued.publicationId);
  if (prior) {
    const { noticeId: originalId, postingEntry: _entry, ...original } = JSON.parse(prior.record);
    requireFact(isDeepStrictEqual(original, facts), 'POSTING_ALREADY_RECORDED');
    return resourceRef('notices', originalId);
  }
  const entry = validateRecord('NoticeRecord', {
    ...notice,
    postingEntry: {
      recordedByPersonId: actor.personId,
      appointmentId: appointment.appointmentId,
      appointmentGeneration: appointment.generation,
      recordedAt: new Date(now).toISOString(),
      noticePolicyId: terms.notice.policyId,
      policyDigest: digest(terms),
      deadlineAt: postingDeadline(fact, terms.deadline),
    },
  });
  db.prepare('INSERT INTO publication_postings(workspace,scope,id,publication,record) VALUES(?,?,?,?,?)').run(
    actor.workspaceId,
    actor.scopeId,
    noticeId,
    issued.publicationId,
    JSON.stringify(entry),
  );
  return resourceRef('notices', noticeId);
}

/**
 * @param {{ db: import('node:sqlite').DatabaseSync, venueResults: import('./venue-results.mjs').VenueResults }} results
 * @param {any} actor
 * @param {import('./candidate-input.mjs').ReservedCut} cut
 * @param {number} now
 */
export function postingForCertification({ db, venueResults }, actor, cut, now) {
  const plan = venueResults.plans.get(actor.scopeId);
  const terms = resolvePostingProcedure(db, actor.workspaceId, plan.scope, plan.basis);
  if (!terms) return null;
  const bulletin = currentBulletin(db, actor);
  requireFact(bulletin, 'OFFICIAL_POSTING_REQUIRED');
  const former = parseReservedCut(bulletin.cut);
  requireFact(
    former.registerDigest === cut.registerDigest &&
      former.procedure.ruleBasisDigest === cut.procedure.ruleBasisDigest &&
      isDeepStrictEqual(former.inputSubmissionIds, cut.inputSubmissionIds),
    'POSTING_EDITION_CHANGED',
  );
  const saved = db
    .prepare('SELECT record FROM publication_postings WHERE workspace=? AND scope=? AND publication=?')
    .get(actor.workspaceId, actor.scopeId, bulletin.id);
  requireFact(saved, 'OFFICIAL_POSTING_REQUIRED');
  const record = JSON.parse(/** @type {string} */ (saved.record)),
    entry = record.postingEntry;
  requireFact(entry.policyDigest === digest(terms), 'POSTING_POLICY_MISMATCH');
  requireFact(entry.deadlineAt, 'POSTING_DEADLINE_REVIEW_REQUIRED');
  const when = utcInstantKey(new Date(now).toISOString()),
    end = utcInstantKey(entry.deadlineAt);
  requireFact(when > end || (when === end && terms.deadline.boundary === 'EXCLUSIVE'), 'POSTING_WINDOW_OPEN');
  return record.noticeId;
}
