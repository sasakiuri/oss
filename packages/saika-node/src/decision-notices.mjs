// SPDX-License-Identifier: MIT
import { isDeepStrictEqual } from 'node:util';
import { authorityPayloadDigest as digest } from './procedure-validation.mjs';
import { ApiError, resourceRef } from './wire.mjs';

function check(condition, code, status = 409) {
  if (!condition) throw new ApiError(status, code);
}

export function pinNoticePolicy(db, workspace, decision, receipt, authority, bundle) {
  const policy = bundle.noticePolicies.find((p) => p.policyId === decision.proposal.noticePolicyId);
  check(policy, 'NOTICE_POLICY_UNAVAILABLE');
  const sources = {
    REPORTER: [receipt.reportedByRef],
    REPRESENTATIVE: [receipt.representation?.representativeRef],
    PARTY_SUBMITTERS: db
      .prepare(
        "SELECT DISTINCT json_extract(CAST(record_bytes AS TEXT),'$.partyId') AS id FROM case_entries WHERE workspace=? AND case_id=? AND revision<=? AND operation='RecordPartySubmission'",
      )
      .all(workspace, receipt.caseId, BigInt(decision.proposal.expectedCaseRevision))
      .map((row) => row.id),
  };
  const knownRecipients = [...new Set(Object.values(sources).flat().filter(Boolean))].sort();
  const selected = (policy.recipientSources ?? []).flatMap((source) => sources[source] ?? []);
  const recipientsKnown =
    !!policy.recipientSources?.length &&
    policy.recipientSources.every((source) => sources[source]?.length && sources[source].every(Boolean));
  const requiredRecipients = [...new Set(selected.filter(Boolean))].sort();
  const deadline = policy.deadlinePolicyId
    ? bundle.deadlinePolicies.find((p) => p.policyId === policy.deadlinePolicyId)
    : null;
  check(!policy.deadlinePolicyId || deadline, 'NOTICE_POLICY_UNAVAILABLE');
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
  const meet = receipt.scope.meetId;
  const load = (kind, id, revision) =>
    db
      .prepare('SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind=? AND id=? AND version=?')
      .get(workspace, meet, kind, id, BigInt(revision));
  const row = load('authority-policies', decision.authority.policyId, decision.authority.policyRevision);
  check(row, 'NOTICE_POLICY_UNAVAILABLE');
  const authority = JSON.parse(row.record);
  const manifests = db
    .prepare("SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='rules' AND id=?")
    .all(workspace, meet, authority.eventRuleManifestId);
  const manifest = manifests
    .map((row) => JSON.parse(row.record))
    .find((m) => m.activation === 'VERIFIED_FOR_EVENT' && digest(m) === decision.proposal.ruleManifestDigest);
  check(
    manifest?.authorityPolicyPins.some(
      (pin) =>
        pin.policyId === authority.policyId &&
        pin.policyRevision === authority.policyRevision &&
        pin.policyDigest === digest(authority),
    ),
    'NOTICE_POLICY_UNAVAILABLE',
  );
  const bundles = db
    .prepare(
      "SELECT record FROM authority_registry WHERE workspace=? AND meet=? AND kind='procedure-bundles' AND json_extract(record,'$.bundleDigest')=?",
    )
    .all(workspace, meet, manifest.procedureBundleDigest);
  check(bundles.length === 1, 'NOTICE_POLICY_UNAVAILABLE');
  const bundle = JSON.parse(bundles[0].record);
  const { bundleDigest, ...contents } = bundle;
  check(digest(contents) === bundleDigest, 'NOTICE_POLICY_UNAVAILABLE');
  return pinNoticePolicy(db, workspace, decision, receipt, authority, bundle);
}

export function recordDecisionNotice({
  notice,
  decision,
  pin,
  previous,
  status,
  outbox,
  outboxRevision,
  verifyBlob,
  save,
  personId,
  now,
}) {
  const { service } = notice;
  const { policy, deadline } = pin;
  check(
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
  check(
    policy.purpose !== 'OFFICIAL_POSTING' &&
      policy.purpose === notice.purpose &&
      policy.allowedChannels.includes(notice.channel) &&
      notice.legalTriggerPolicyId === null,
    'NOTICE_POLICY_MISMATCH',
  );
  const recipients = notice.recipientRefs;
  check(
    recipients.length &&
      new Set(recipients).size === recipients.length &&
      recipients.every((ref) =>
        (policy.recipientSources?.length ? pin.requiredRecipients : pin.knownRecipients).includes(ref),
      ),
    'NOTICE_RECIPIENT_UNVERIFIED',
  );
  const delivered = service.event === 'RECEIVED';
  check(
    delivered ? recipients.length === 1 && service.receivedByRef === recipients[0] : service.receivedByRef === null,
    'NOTICE_RECEIPT_MISMATCH',
  );
  check(
    notice.fact.occurredAt &&
      Date.parse(notice.fact.occurredAt) >= Date.parse(decision.issuedAt.occurredAt) &&
      Date.parse(notice.fact.occurredAt) <= now,
    'NOTICE_TIME_INVALID',
  );
  const proof = notice.fact.evidenceRefs;
  check(
    proof.length &&
      (service.event === 'DISPATCHED' ||
        (['OFFICIAL_ATTESTATION', 'DOCUMENT', 'RECEIPT'].includes(notice.fact.basis) &&
          proof.some((ref) => ref.kind === 'NOTICE_PROOF' || ref.kind === 'SIGNED_MINUTES'))),
    'NOTICE_EVIDENCE_REQUIRED',
  );
  for (const ref of [...proof, ...service.copyVerificationRefs]) verifyBlob(ref.digest);
  if (notice.servedContentDigest !== pin.decisionDigest) {
    verifyBlob(notice.servedContentDigest);
    check(
      service.copyVerificationRefs.some(
        (r) =>
          ['SIGNED_MINUTES', 'DOCUMENT', 'NOTICE_PROOF'].includes(r.kind) && r.digest !== notice.servedContentDigest,
      ),
      'NOTICE_COPY_UNVERIFIED',
    );
  }
  if (service.sourceNoticeId !== null) {
    const sent = previous.find((row) => row.noticeId === service.sourceNoticeId);
    check(
      sent &&
        sent.service.event === 'DISPATCHED' &&
        sent.servedContentDigest === notice.servedContentDigest &&
        sent.channel === notice.channel &&
        sent.purpose === notice.purpose &&
        recipients.every((ref) => sent.recipientRefs.includes(ref)) &&
        Date.parse(sent.fact.occurredAt) <= Date.parse(notice.fact.occurredAt),
      'NOTICE_DISPATCH_MISMATCH',
    );
  }
  const { noticeId, ...facts } = notice;
  for (const old of previous) {
    const { noticeId: priorId, serviceEntry, ...oldFacts } = old;
    if (isDeepStrictEqual(facts, oldFacts)) return resourceRef('notices', priorId);
    check(priorId !== noticeId, 'NOTICE_ID_CONFLICT');
  }
  const requiresReview = !!deadline && deadline.trigger !== 'NOT_APPLICABLE' && policy.purpose !== 'INFORMATION';
  const entry = {
    ...notice,
    serviceEntry: {
      recordedByPersonId: personId,
      recordedAt: new Date(now).toISOString(),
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
  const revision = String(BigInt(status.statusRevision) + 1n);
  save('decision-status', decision.decisionId, revision, {
    ...status,
    statusRevision: revision,
    noticeState,
    pendingNoticeRecipientRefs: pending,
    noticeIds: [...status.noticeIds, noticeId],
  });
  save('decision-outbox', decision.decisionId, BigInt(outboxRevision) + 1n, { ...outbox, noticeState });
  return ref;
}
