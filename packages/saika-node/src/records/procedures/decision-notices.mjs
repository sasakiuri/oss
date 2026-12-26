// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { hasTable } from '../../ledger/ledger-transaction.mjs';
import { authorityPayloadDigest as digest, containsScope } from '../../procedure-validation.mjs';
import { resolveIssuedProcedure, resolveIssuedRemedy, resolveManifestPolicy } from '../../rule-manifest.mjs';
import { ApiError, requireValue, resourceRef } from '../../wire.mjs';
import { casePartySources } from '../cases/case-entries.mjs';
import { isCurrentDecision, isUnstayed, procedureRecord } from '../cases/procedure-records.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

import { verifyCorrectedCopy } from './notice-copy-correction.mjs';
import {
  assignedCase,
  recordCommand,
  requireRecord,
  saveNextRecord,
  saveRecord,
  saveStatusRecord,
  unresolvedConflict,
} from './procedure-case.mjs';
import { activeAppointment, individualMandates, officialAppointments } from './procedure-mandates.mjs';

/** @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore */

export function pinNoticePolicy(db, workspace, decision, receipt, authority, bundle) {
  const policy = bundle.noticePolicies.find((p) => p.policyId === decision.proposal.noticePolicyId);
  requireValue(policy, 'NOTICE_POLICY_UNAVAILABLE');
  const sources = casePartySources(db, workspace, receipt, decision.proposal.expectedCaseRevision);
  const knownRecipients = [...new Set(Object.values(sources).flat().filter(Boolean))].sort();
  const selected = (policy.recipientSources ?? []).flatMap((source) => sources[source] ?? []);
  const recipientsKnown =
    !!policy.recipientSources?.length &&
    policy.recipientSources.every((source) => sources[source]?.length && sources[source].every(Boolean));
  const requiredRecipients = [...new Set(selected.filter(Boolean))].sort();
  const deadline = policy.deadlinePolicyId
    ? bundle.deadlinePolicies.find((p) => p.policyId === policy.deadlinePolicyId)
    : null;
  requireValue(!policy.deadlinePolicyId || deadline, 'NOTICE_POLICY_UNAVAILABLE');
  return {
    policy,
    deadline,
    authorityRoles: authority.authorityRoles,
    knownRecipients,
    requiredRecipients,
    recipientsKnown,
    decisionDigest: digest(decision),
  };
}

/** Resolve only the adopted edition recorded in a pre-existing issued decision. */
export function historicalNoticePolicy(db, workspace, decision, receipt) {
  try {
    const { policy, bundle } = resolveIssuedProcedure(db, workspace, receipt.scope.meetId, decision);
    return pinNoticePolicy(db, workspace, decision, receipt, policy, bundle);
  } catch (error) {
    if (error instanceof ApiError && error.status === 409) throw new ApiError(409, 'NOTICE_POLICY_UNAVAILABLE');
    throw error;
  }
}

export function recordDecisionNotice({
  notice,
  decision,
  issuedThrough,
  pin,
  previous,
  status,
  outbox,
  verifyBlob,
  save,
  saveNext,
  saveStatus,
  personId,
  now,
}) {
  const { service } = notice;
  const { policy, deadline } = pin;
  requireValue(
    service &&
      !notice.serviceEntry &&
      notice.publicationId === null &&
      notice.publicationPurpose === null &&
      notice.caseId === decision.proposal.caseId &&
      notice.decisionId === decision.decisionId &&
      service.decisionRevision === decision.decisionRevision &&
      service.decisionDigest === pin.decisionDigest,
    'NOTICE_VERSION_MISMATCH',
  );
  requireValue(
    policy.purpose !== 'OFFICIAL_POSTING' &&
      policy.purpose === notice.purpose &&
      policy.allowedChannels.includes(notice.channel) &&
      notice.legalTriggerPolicyId === null,
    'NOTICE_POLICY_MISMATCH',
  );
  const recipients = notice.recipientRefs;
  requireValue(
    recipients.length &&
      new Set(recipients).size === recipients.length &&
      recipients.every((ref) =>
        (policy.recipientSources?.length ? pin.requiredRecipients : pin.knownRecipients).includes(ref),
      ),
    'NOTICE_RECIPIENT_UNVERIFIED',
  );
  const delivered = service.event === 'RECEIVED';
  requireValue(
    delivered ? recipients.length === 1 && service.receivedByRef === recipients[0] : service.receivedByRef === null,
    'NOTICE_RECEIPT_MISMATCH',
  );
  const recordedAt = new Date(now).toISOString();
  const occurred = notice.fact.occurredAt && utcInstantKey(notice.fact.occurredAt);
  requireValue(
    occurred &&
      Number.isFinite(Date.parse(notice.fact.occurredAt)) &&
      issuedThrough &&
      occurred >= utcInstantKey(issuedThrough) &&
      occurred <= utcInstantKey(recordedAt),
    'NOTICE_TIME_INVALID',
  );
  const proof = notice.fact.evidenceRefs;
  requireValue(
    proof.length &&
      (service.event === 'DISPATCHED' ||
        (['OFFICIAL_ATTESTATION', 'DOCUMENT', 'RECEIPT'].includes(notice.fact.basis) &&
          proof.some((ref) => ref.kind === 'NOTICE_PROOF' || ref.kind === 'SIGNED_MINUTES'))),
    'NOTICE_EVIDENCE_REQUIRED',
  );
  for (const ref of [...proof, ...service.copyVerificationRefs]) verifyBlob(ref.digest);
  if (notice.servedContentDigest !== pin.decisionDigest) {
    verifyBlob(notice.servedContentDigest);
    requireValue(
      service.copyVerificationRefs.some(
        (r) =>
          ['SIGNED_MINUTES', 'DOCUMENT', 'NOTICE_PROOF'].includes(r.kind) && r.digest !== notice.servedContentDigest,
      ),
      'NOTICE_COPY_UNVERIFIED',
    );
  }
  if (service.sourceNoticeId !== null) {
    const sent = previous.find((row) => row.noticeId === service.sourceNoticeId);
    requireValue(
      sent &&
        sent.service.event === 'DISPATCHED' &&
        sent.servedContentDigest === notice.servedContentDigest &&
        sent.channel === notice.channel &&
        sent.purpose === notice.purpose &&
        recipients.every((ref) => sent.recipientRefs.includes(ref)) &&
        sent.fact.occurredAt &&
        utcInstantKey(sent.fact.occurredAt) <= occurred,
      'NOTICE_DISPATCH_MISMATCH',
    );
  }
  const { noticeId, ...facts } = notice;
  for (const old of previous) {
    const { noticeId: priorId, serviceEntry: _serviceEntry, ...oldFacts } = old;
    if (isDeepStrictEqual(facts, oldFacts)) return resourceRef('notices', priorId);
    requireValue(priorId !== noticeId, 'NOTICE_ID_CONFLICT');
  }
  const requiresReview = !!deadline && deadline.trigger !== 'NOT_APPLICABLE' && policy.purpose !== 'INFORMATION';
  const entry = {
    ...notice,
    serviceEntry: {
      recordedByPersonId: personId,
      recordedAt,
      noticePolicyId: policy.policyId,
      applicableDeadlinePolicyId: policy.deadlinePolicyId ?? null,
      deadlineReview: !requiresReview
        ? 'NOT_APPLICABLE'
        : service.event === 'DISPATCHED'
          ? 'NO_TRIGGER_FROM_DISPATCH'
          : 'OFFICIAL_REVIEW_REQUIRED',
    },
  };
  const ref = save('notices', noticeId, 1, entry);
  const served = new Set(
    [...previous, entry].filter((item) => item.service.event === 'RECEIVED').flatMap((item) => item.recipientRefs),
  );
  const pending = pin.requiredRecipients.filter((person) => !served.has(person));
  const noticeState = !pin.recipientsKnown
    ? 'RECIPIENT_REVIEW_REQUIRED'
    : !pending.length
      ? 'RECIPIENTS_CONFIRMED'
      : served.size
        ? 'PARTIALLY_RECEIVED'
        : 'PENDING';
  saveStatus(status, { noticeState, pendingNoticeRecipientRefs: pending, noticeIds: [...status.noticeIds, noticeId] });
  saveNext('decision-outbox', decision.decisionId, { ...outbox, noticeState });
  return ref;
}

/** @param {DeliberationStore} store */
export function noticeContext(store, w, actor, caseId, decisionId) {
  const { current } = assignedCase(store, w, actor, caseId);
  const item = requireRecord(store, w, 'decisions', decisionId);
  requireValue(item.caseId === caseId, 'NOT_FOUND', 404);
  const decision = item.value;
  const snapshot = procedureRecord(store.db, w, 'decision-notice-policy', decisionId);
  const pin = snapshot?.caseId === caseId ? snapshot.value : historicalNoticePolicy(store.db, w, decision, current);
  const mandates = officialAppointments(store, w, current.scope).filter(
    (a) => a.personId === actor.personId && activeAppointment(store, a, current.scope),
  );
  const recorders = mandates.filter(
    (a) =>
      (a.role === 'CLERK' || pin.authorityRoles.includes(a.role)) &&
      a.eligibleFunctions.includes('RecordDecisionNotice'),
  );
  const canReview = mandates.some(
    (a) => pin.authorityRoles.includes(a.role) && a.eligibleFunctions.includes('IssueDecision'),
  );
  return { decision, pin, current, recorders, canReview };
}

/** @param {DeliberationStore} store */
export function copyCorrectionAuthority(store, w, actor, current, decision) {
  const unavailable = { policy: null, mandates: [] };
  if (decision.recordOrigin !== 'NATIVE_ISSUANCE' || current.decisionHeadId !== decision.decisionId) return unavailable;
  let policy;
  try {
    const { manifest, remedy } = resolveIssuedRemedy(store.db, w, actor.meetId, decision);
    if (!remedy?.correctionAuthorityPolicyId || !containsScope(remedy.scope, current.scope)) return unavailable;
    policy = resolveManifestPolicy(store.db, w, actor.meetId, manifest, remedy.correctionAuthorityPolicyId);
  } catch (e) {
    if (e instanceof ApiError && e.status === 409) return unavailable;
    throw e;
  }
  if (
    policy.method !== 'INDIVIDUAL' ||
    policy.requiredConsultationRoles.length ||
    !containsScope(policy.scope, current.scope)
  )
    return unavailable;
  const mandates = unresolvedConflict(store, w, current.caseId, actor.personId)
    ? []
    : individualMandates(store, w, actor, { current, policy }).filter((a) =>
        a.eligibleFunctions.includes('RecordDecisionNotice'),
      );
  return { policy, mandates };
}

/**
 * @param {DeliberationStore} store
 * @param {string} w
 * @param {import('./procedure-operations.mjs').CommandFor<'RecordDecisionNotice'>} cmd
 */
export function recordNotice(store, w, actor, cmd, bytes) {
  const notice = cmd.payload.notice,
    { caseId, decisionId } = notice,
    service = 'service' in notice ? notice.service : undefined;
  requireValue(caseId && decisionId && service, 'NOTICE_SERVICE_REQUIRED', 422);
  requireValue([caseId, decisionId, notice.noticeId].includes(cmd.targetId), 'COMMAND_TARGET_MISMATCH', 422);
  const { decision, pin, current, recorders } = noticeContext(store, w, actor, caseId, decisionId);
  if (service.copyCorrection) {
    const { policy, mandates } = copyCorrectionAuthority(store, w, actor, current, decision);
    requireValue(
      policy &&
        policy.policyId === service.copyCorrection.authorityPolicyId &&
        policy.policyRevision === service.copyCorrection.policyRevision,
      'CORRECTION_AUTHORITY_UNAVAILABLE',
    );
    requireValue(
      mandates.some(
        (a) => a.appointmentId === service.recordingAppointmentId && a.generation === service.appointmentGeneration,
      ),
      'CORRECTION_MANDATE_REQUIRED',
      403,
    );
  } else {
    requireValue(
      recorders.some(
        (a) => a.appointmentId === service.recordingAppointmentId && a.generation === service.appointmentGeneration,
      ),
      'NOTICE_MANDATE_REQUIRED',
      403,
    );
  }
  recordCommand(store, w, caseId, actor, cmd.commandId, bytes);
  const status = requireRecord(store, w, 'decision-status', decisionId).value,
    outbox = requireRecord(store, w, 'decision-outbox', decisionId);
  const previous = store.db
    .prepare(
      "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='notices' AND json_extract(record,'$.decisionId')=? ORDER BY rowid",
    )
    .all(w, caseId, decisionId)
    .map((row) => JSON.parse(/** @type {string} */ (row.record)));
  if (service.copyCorrection) {
    requireValue(isCurrentDecision(status, decisionId) && isUnstayed(status), 'DECISION_NOT_CURRENT');
    verifyCorrectedCopy(notice, decision, previous, (hash) =>
      store.blobs.content(w, actor.principalId, hash, decision.proposal.scope),
    );
  }
  const issuedThrough =
    decision.recordOrigin === 'VERIFIED_EXTERNAL_FACT'
      ? requireRecord(store, w, 'external-verifications', decision.authority.externalVerificationId).value.review
          .decisionThrough
      : decision.issuedAt.occurredAt;
  if (hasTable(store.db, 'publication_postings')) {
    requireValue(
      !store.db.prepare('SELECT 1 FROM publication_postings WHERE workspace=? AND id=?').get(w, notice.noticeId),
      'NOTICE_ID_CONFLICT',
    );
  }
  return recordDecisionNotice({
    issuedThrough,
    notice,
    decision,
    pin,
    previous,
    status,
    outbox: outbox.value,
    verifyBlob: (hash) => store.blobs.content(w, actor.principalId, hash, decision.proposal.scope),
    save: (kind, id, rev, body) => saveRecord(store, w, caseId, kind, id, rev, body, actor),
    saveNext: (kind, id, body) => saveNextRecord(store, w, caseId, kind, id, body, actor),
    saveStatus: (value, changes) => saveStatusRecord(store, w, caseId, value, changes, actor),
    personId: actor.personId,
    now: store.clock(),
  });
}
