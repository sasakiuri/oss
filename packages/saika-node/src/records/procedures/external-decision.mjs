// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { approvedAction, historicalMandate, requireAppointment } from '../../authority-registry.mjs';
import { authorityPayloadDigest as digest, containsScope } from '../../procedure-validation.mjs';
import { resolveRecordedProcedure } from '../../rule-manifest.mjs';
import { requireValue, validateRecord } from '../../wire.mjs';
import { elapsedAtLeast } from '../cases/utc-instant.mjs';

function sameMembers(left, right) {
  const members = new Set(left);
  return (
    members.size === left.length &&
    members.size === right.length &&
    new Set(right).size === right.length &&
    right.every((id) => members.has(id))
  );
}

export function externalDecisionAuthority(db, blobs, workspace, actor, cmd, ctx, cut, now) {
  const {
    proposal,
    externalRecordId,
    proposedDecisionId,
    authorityPolicyId,
    historicalAppointmentEvidence,
    authenticityEvidence,
  } = cmd.payload;
  const { current, owner } = ctx;
  const approval = approvedAction(workspace, actor, cmd.operation, digest(cmd.payload), now);
  const review = approval.externalDecisionReview;
  const verifier = requireAppointment(
    db,
    {
      ...actor,
      appointmentId: review.verifierAppointment.appointmentId,
      appointmentGeneration: review.verifierAppointment.generation,
    },
    current.scope,
    cmd.operation,
    now,
    'MANDATE_REQUIRED',
  );
  requireValue(
    ctx.policy.authorityRoles.includes(verifier.role) &&
      approval.authorityId === verifier.appointingAuthorityId &&
      approval.verifiedByPersonId === actor.personId,
    'EXTERNAL_VERIFIER_MISMATCH',
  );
  const recorded = db
    .prepare(
      "SELECT record_bytes,record_digest FROM case_entries WHERE workspace=? AND case_id=? AND entry_id=? AND operation='RecordExternalDecisionEvidence'",
    )
    .get(workspace, current.caseId, externalRecordId);
  requireValue(
    recorded &&
      cut.evidenceIds.includes(externalRecordId) &&
      sameMembers(review.reviewedExternalRecordIds, cut.evidenceIds),
    'EXTERNAL_EVIDENCE_NOT_RECONCILED',
  );
  const source = JSON.parse(
    /** @type {any} JSON.parse reads the buffer as text. */ (Buffer.from(recorded.record_bytes)),
  );
  const recorder = source.recordedByPrincipalId ?? owner;
  requireValue(
    recorder !== actor.principalId &&
      review.sourceRecorderPersonId !== actor.personId &&
      (!source.recordedByPersonId || review.sourceRecorderPersonId === source.recordedByPersonId) &&
      !source.claimedDeciders.includes(actor.personId),
    'EXTERNAL_VERIFIER_NOT_INDEPENDENT',
  );
  blobs.content(workspace, recorder, source.documentDigest, current.scope);
  requireValue(
    historicalAppointmentEvidence.length &&
      authenticityEvidence.length &&
      (review.noticeStatus !== 'DOCUMENTED' || review.noticeEvidenceRefs.length),
    'EXTERNAL_VERIFICATION_EVIDENCE_REQUIRED',
  );
  for (const ref of [
    ...historicalAppointmentEvidence,
    ...authenticityEvidence,
    ...approval.evidenceRefs,
    ...review.applicableRuleEvidenceRefs,
    ...review.noticeEvidenceRefs,
  ])
    blobs.content(workspace, actor.principalId, ref.digest, current.scope);

  const history =
    authorityPolicyId === ctx.policy.policyId &&
    review.policyRevision === ctx.policy.policyRevision &&
    digest(ctx.manifest) === proposal.ruleManifestDigest
      ? ctx
      : resolveRecordedProcedure(db, workspace, current.scope.meetId, {
          policyId: authorityPolicyId,
          policyRevision: review.policyRevision,
          manifestDigest: proposal.ruleManifestDigest,
        });
  const { policy, manifest, bundle } = history;
  requireValue(
    authorityPolicyId === policy.policyId &&
      proposal.procedurePolicyId === policy.policyId &&
      ['PANEL', 'INDIVIDUAL'].includes(policy.method) &&
      policy.decisionKind === current.caseKind &&
      containsScope(policy.scope, current.scope) &&
      containsScope(manifest.scope, current.scope) &&
      containsScope(bundle.scope, current.scope),
    'HISTORICAL_JURISDICTION_UNCONFIRMED',
  );

  const { decisionFrom, decisionThrough } = review;
  requireValue(
    elapsedAtLeast(decisionFrom, decisionThrough) && elapsedAtLeast(decisionThrough, new Date(now).toISOString()),
    'HISTORICAL_TIME_UNCONFIRMED',
  );
  const { occurredAt, uncertaintyMs } = source.claimedDecisionTime;
  if (occurredAt !== null) {
    const margin = BigInt(uncertaintyMs ?? 0);
    requireValue(
      elapsedAtLeast(decisionFrom, occurredAt, margin) && elapsedAtLeast(occurredAt, decisionThrough, margin),
      'HISTORICAL_TIME_UNCONFIRMED',
    );
  }
  const mandate = (pin) => historicalMandate(db, workspace, current.scope, pin, decisionFrom, decisionThrough);
  const deciding = review.decidingAppointments.map(mandate);
  requireValue(
    sameMembers(
      deciding.map((a) => a.personId),
      source.claimedDeciders,
    ) &&
      deciding.length >= policy.minimumDistinctMembers &&
      deciding.length >= policy.quorumRequired &&
      (policy.method !== 'INDIVIDUAL' || deciding.length === 1) &&
      deciding.every(
        (a) =>
          policy.authorityRoles.includes(a.role) &&
          a.eligibleFunctions.includes(policy.method === 'PANEL' ? 'RecordBallot' : 'IssueDecision'),
      ) &&
      policy.requiredSeats.every((seat) => deciding.filter((a) => a.role === seat.role).length >= seat.count),
    'HISTORICAL_AUTHORITY_UNCONFIRMED',
  );
  const consulted = review.consultedAppointments.map(mandate);
  requireValue(
    consulted.every((a) => a.eligibleFunctions.includes('RecordConsultation') && a.personId !== actor.personId) &&
      policy.requiredConsultationRoles.every((role) => consulted.some((a) => a.role === role)),
    'HISTORICAL_CONSULTATION_UNCONFIRMED',
  );

  const audit = validateRecord('ExternalDecisionVerification', {
    verificationId: cmd.commandId,
    caseId: current.caseId,
    externalRecordId,
    decisionId: proposedDecisionId,
    sourceRecorderPrincipalId: recorder,
    verifiedByPrincipalId: actor.principalId,
    verifiedByPersonId: actor.personId,
    authorityId: approval.authorityId,
    documentDigest: source.documentDigest,
    sourceRecordDigest: recorded.record_digest,
    proposalDigest: proposal.proposalDigest,
    reviewingManifestDigest: digest(ctx.manifest),
    reviewingPolicyId: ctx.policy.policyId,
    reviewingPolicyRevision: ctx.policy.policyRevision,
    verifiedAt: new Date(now).toISOString(),
    verificationMethod: approval.verificationMethod,
    review,
    historicalAppointmentEvidence,
    authenticityEvidence,
    verificationEvidence: approval.evidenceRefs,
  });
  return {
    policy,
    manifest,
    bundle,
    audit,
    decision: {
      decisionId: proposedDecisionId,
      decisionRevision: '1',
      proposal,
      authority: {
        policyId: policy.policyId,
        policyRevision: policy.policyRevision,
        appointmentIds: deciding.map((a) => a.appointmentId),
        panelSnapshotId: null,
        ballotIds: [],
        castingVoteId: null,
        consultationIds: [],
        externalVerificationId: cmd.commandId,
      },
      issuedAt: source.claimedDecisionTime,
      recordedByPersonId: actor.personId,
      decidedByPersonIds: source.claimedDeciders,
      supersedesDecisionId: null,
      statusAtRecord: 'ISSUED',
      recordOrigin: 'VERIFIED_EXTERNAL_FACT',
    },
  };
}
