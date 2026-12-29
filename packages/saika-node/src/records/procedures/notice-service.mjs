// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

import { requireValue, resourceRef } from '../../wire.mjs';
import { utcInstantKey } from '../cases/utc-instant.mjs';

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
