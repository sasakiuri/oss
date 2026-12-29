// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { requireValue, resourceRef } from '../../wire.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

/**
 * @typedef {Extract<import('@sasakiuri/saika-protocol/v3').NoticeRecord, { publicationId: null }>} ServiceNotice
 * @typedef {object} NoticePin
 * @property {import('@sasakiuri/saika-protocol/v3').NoticePolicy} policy
 * @property {import('@sasakiuri/saika-protocol/v3').DeadlinePolicy | null} deadline
 * @property {string} decisionDigest
 * @property {string[]} requiredRecipients
 * @property {string[]} knownRecipients
 * @property {boolean} recipientsKnown
 */

/**
 * Most receipts name one person. For group dispatches keep only the recipients still to be matched.
 * @param {string[]} recipients
 * @param {string[]} permitted
 */
function includesRecipients(recipients, permitted) {
  if (recipients.length === 1) return permitted.includes(recipients[0]);
  const remaining = new Set(recipients);
  if (!remaining.size || remaining.size !== recipients.length) return false;
  for (const ref of permitted) {
    remaining.delete(ref);
    if (!remaining.size) return true;
  }
  return false;
}

/**
 * @param {import('@sasakiuri/saika-protocol/v3').NoticeRecord} notice
 * @param {import('@sasakiuri/saika-protocol/v3').DecisionRecord} decision
 * @param {NoticePin} pin
 * @returns {asserts notice is ServiceNotice}
 */
function checkNoticeParties(notice, decision, pin) {
  const { policy } = pin;
  requireValue(
    'service' in notice &&
      notice.service &&
      !notice.serviceEntry &&
      notice.publicationId === null &&
      notice.publicationPurpose === null &&
      notice.caseId === decision.proposal.caseId &&
      notice.decisionId === decision.decisionId &&
      notice.service.decisionRevision === decision.decisionRevision &&
      notice.service.decisionDigest === pin.decisionDigest,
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
  const permitted = policy.recipientSources?.length ? pin.requiredRecipients : pin.knownRecipients;
  requireValue(includesRecipients(recipients, permitted), 'NOTICE_RECIPIENT_UNVERIFIED');
  const { service } = notice;
  const delivered = service.event === 'RECEIVED';
  requireValue(
    delivered ? recipients.length === 1 && service.receivedByRef === recipients[0] : service.receivedByRef === null,
    'NOTICE_RECEIPT_MISMATCH',
  );
}

/** @param {ServiceNotice} notice */
function checkNoticeTime(notice, issuedThrough, recordedAt) {
  const occurred = notice.fact.occurredAt && utcInstantKey(notice.fact.occurredAt);
  requireValue(
    occurred &&
      Number.isFinite(Date.parse(notice.fact.occurredAt)) &&
      issuedThrough &&
      occurred >= utcInstantKey(issuedThrough) &&
      occurred <= utcInstantKey(recordedAt),
    'NOTICE_TIME_INVALID',
  );
  return occurred;
}

/**
 * @param {ServiceNotice} notice
 * @param {(digest:string)=>void} verifyBlob
 */
function checkNoticeProof(notice, decisionDigest, verifyBlob) {
  const { service } = notice;
  const proof = notice.fact.evidenceRefs;
  requireValue(
    proof.length &&
      (service.event === 'DISPATCHED' ||
        (['OFFICIAL_ATTESTATION', 'DOCUMENT', 'RECEIPT'].includes(notice.fact.basis) &&
          proof.some((ref) => ref.kind === 'NOTICE_PROOF' || ref.kind === 'SIGNED_MINUTES'))),
    'NOTICE_EVIDENCE_REQUIRED',
  );
  for (const ref of [...proof, ...service.copyVerificationRefs]) verifyBlob(ref.digest);
  if (notice.servedContentDigest !== decisionDigest) {
    verifyBlob(notice.servedContentDigest);
    requireValue(
      service.copyVerificationRefs.some(
        (r) =>
          ['SIGNED_MINUTES', 'DOCUMENT', 'NOTICE_PROOF'].includes(r.kind) && r.digest !== notice.servedContentDigest,
      ),
      'NOTICE_COPY_UNVERIFIED',
    );
  }
}

/**
 * @param {ServiceNotice} notice
 * @param {ServiceNotice[]} previous
 */
function checkDispatch(notice, previous, occurred) {
  if (notice.service.sourceNoticeId === null) return;
  const sent = previous.find((row) => row.noticeId === notice.service.sourceNoticeId);
  requireValue(
    sent &&
      sent.service.event === 'DISPATCHED' &&
      sent.servedContentDigest === notice.servedContentDigest &&
      sent.channel === notice.channel &&
      sent.purpose === notice.purpose &&
      includesRecipients(notice.recipientRefs, sent.recipientRefs) &&
      sent.fact.occurredAt &&
      utcInstantKey(sent.fact.occurredAt) <= occurred,
    'NOTICE_DISPATCH_MISMATCH',
  );
}

/**
 * Compare in filing order. An exact duplicate reuses the first reference.
 * A conflicting use of the same ID must still be refused as soon as it is seen.
 * @param {ServiceNotice} notice
 * @param {ServiceNotice[]} previous
 */
function previousNotice(notice, previous) {
  const { noticeId, ...facts } = notice;
  for (const old of previous) {
    const { noticeId: priorId, serviceEntry: _serviceEntry, ...oldFacts } = old;
    if (isDeepStrictEqual(facts, oldFacts)) return resourceRef('notices', priorId);
    requireValue(priorId !== noticeId, 'NOTICE_ID_CONFLICT');
  }
  return null;
}

/**
 * @param {NoticePin} pin
 * @param {import('@sasakiuri/saika-protocol/v3').NoticeServiceEvent} service
 * @returns {import('@sasakiuri/saika-protocol/v3').NoticeServiceEntry['deadlineReview']}
 */
function deadlineReview({ deadline, policy }, service) {
  if (!deadline || deadline.trigger === 'NOT_APPLICABLE' || policy.purpose === 'INFORMATION') return 'NOT_APPLICABLE';
  return service.event === 'DISPATCHED' ? 'NO_TRIGGER_FROM_DISPATCH' : 'OFFICIAL_REVIEW_REQUIRED';
}

/**
 * @returns {import('@sasakiuri/saika-protocol/v3').DecisionNoticeState}
 */
function receiptState(recipientsKnown, pendingCount, servedCount) {
  if (!recipientsKnown) return 'RECIPIENT_REVIEW_REQUIRED';
  if (!pendingCount) return 'RECIPIENTS_CONFIRMED';
  return servedCount ? 'PARTIALLY_RECEIVED' : 'PENDING';
}

/**
 * @param {NoticePin} pin
 * @param {ServiceNotice[]} previous
 * @param {ServiceNotice} entry
 */
function receiptProgress(pin, previous, entry) {
  /** @type {Set<string>} */
  const served = new Set();
  /** @param {ServiceNotice} notice */
  function includeReceipt(notice) {
    if (notice.service.event !== 'RECEIVED') return;
    for (const person of notice.recipientRefs) served.add(person);
  }
  for (const notice of previous) includeReceipt(notice);
  includeReceipt(entry);
  const pending = pin.requiredRecipients.filter((person) => !served.has(person));
  const noticeState = receiptState(pin.recipientsKnown, pending.length, served.size);
  return { noticeState, pending };
}

/**
 * @typedef {import('@sasakiuri/saika-protocol/v3').DecisionStatus} DecisionStatus
 * @typedef {Pick<DecisionStatus, 'noticeState' | 'pendingNoticeRecipientRefs' | 'noticeIds'>} NoticeProgress
 */

/**
 * This operation runs within the caller's transaction. Verify evidence and check for replay before the first write.
 * @param {object} input
 * @param {import('@sasakiuri/saika-protocol/v3').NoticeRecord} input.notice
 * @param {import('@sasakiuri/saika-protocol/v3').DecisionRecord} input.decision
 * @param {string} input.issuedThrough
 * @param {NoticePin} input.pin
 * @param {ServiceNotice[]} input.previous
 * @param {DecisionStatus} input.status
 * @param {object} input.outbox
 * @param {(digest: string) => void} input.verifyBlob
 * @param {(kind: 'notices', id: string, revision: 1, value: ServiceNotice) => ReturnType<typeof resourceRef>} input.save
 * @param {(kind: 'decision-outbox', id: string, value: Pick<DecisionStatus, 'noticeState'>) => void} input.saveNext
 * @param {(status: DecisionStatus, progress: NoticeProgress) => void} input.saveStatus
 * @param {string} input.personId
 * @param {number} input.now
 */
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
  const { policy } = pin;
  checkNoticeParties(notice, decision, pin);
  const recordedAt = new Date(now).toISOString();
  const occurred = checkNoticeTime(notice, issuedThrough, recordedAt);
  checkNoticeProof(notice, pin.decisionDigest, verifyBlob);
  checkDispatch(notice, previous, occurred);

  const duplicate = previousNotice(notice, previous);
  if (duplicate) return duplicate;

  const { noticeId } = notice;
  const entry = {
    ...notice,
    serviceEntry: {
      recordedByPersonId: personId,
      recordedAt,
      noticePolicyId: policy.policyId,
      applicableDeadlinePolicyId: policy.deadlinePolicyId ?? null,
      deadlineReview: deadlineReview(pin, notice.service),
    },
  };
  const ref = save('notices', noticeId, 1, entry);
  const { noticeState, pending } = receiptProgress(pin, previous, entry);
  saveStatus(status, { noticeState, pendingNoticeRecipientRefs: pending, noticeIds: [...status.noticeIds, noticeId] });
  saveNext('decision-outbox', decision.decisionId, { ...outbox, noticeState });
  return ref;
}
