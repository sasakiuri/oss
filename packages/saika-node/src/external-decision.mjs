// SPDX-License-Identifier: MIT
import { approvedAction, requireAppointment } from './authority-registry.mjs';
import { authorityPayloadDigest as digest, containsScope } from './procedure-validation.mjs';
import { resolveRecordedProcedure } from './rule-manifest.mjs';
import { ApiError, validateRecord } from './wire.mjs';

function requireFact(condition, code) {
  if (!condition) throw new ApiError(409, code);
}

function sameMembers(left, right) {
  const members = new Set(left);
  return (
    members.size === left.length &&
    members.size === right.length &&
    new Set(right).size === right.length &&
    right.every((id) => members.has(id))
  );
}

function historicalMandate(db, workspace, scope, pin, from, through) {
  const rows = db
    .prepare(
      "SELECT record,operation,CAST(version AS TEXT) AS generation FROM authority_registry WHERE workspace=? AND meet=? AND kind='appointments' AND id=? AND version>=? ORDER BY version LIMIT 2",
    )
    .all(workspace, scope.meetId, pin.appointmentId, BigInt(pin.generation));
  const first = rows[0];
  requireFact(
    first?.generation === pin.generation && first.operation === 'RegisterOfficialAppointment',
    'HISTORICAL_AUTHORITY_UNCONFIRMED',
  );
  const a = JSON.parse(first.record);
  let end = Date.parse(a.validUntil);
  if (rows[1]) {
    const next = JSON.parse(rows[1].record);
    end = Math.min(end, Date.parse(next.endedAt ?? next.validFrom));
  }
  requireFact(
    containsScope(a.scope, scope) && Date.parse(a.validFrom) <= from && through < end,
    'HISTORICAL_AUTHORITY_UNCONFIRMED',
  );
  return a;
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
  requireFact(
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
  requireFact(
    recorded &&
      cut.evidenceIds.includes(externalRecordId) &&
      sameMembers(review.reviewedExternalRecordIds, cut.evidenceIds),
    'EXTERNAL_EVIDENCE_NOT_RECONCILED',
  );
  const source = JSON.parse(Buffer.from(recorded.record_bytes));
  const recorder = source.recordedByPrincipalId ?? owner;
  requireFact(
    recorder !== actor.principalId &&
      review.sourceRecorderPersonId !== actor.personId &&
      (!source.recordedByPersonId || review.sourceRecorderPersonId === source.recordedByPersonId) &&
      !source.claimedDeciders.includes(actor.personId),
    'EXTERNAL_VERIFIER_NOT_INDEPENDENT',
  );
  blobs.content(workspace, recorder, source.documentDigest, current.scope);
  requireFact(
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
  requireFact(
    authorityPolicyId === policy.policyId &&
      proposal.procedurePolicyId === policy.policyId &&
      ['PANEL', 'INDIVIDUAL'].includes(policy.method) &&
      policy.decisionKind === current.caseKind &&
      containsScope(policy.scope, current.scope) &&
      containsScope(manifest.scope, current.scope) &&
      containsScope(bundle.scope, current.scope),
    'HISTORICAL_JURISDICTION_UNCONFIRMED',
  );

  const from = Date.parse(review.decisionFrom),
    through = Date.parse(review.decisionThrough);
  requireFact(from <= through && through <= now, 'HISTORICAL_TIME_UNCONFIRMED');
  if (source.claimedDecisionTime.occurredAt !== null) {
    const occurred = Date.parse(source.claimedDecisionTime.occurredAt);
    const margin = Number(source.claimedDecisionTime.uncertaintyMs ?? 0);
    requireFact(from <= occurred - margin && occurred + margin <= through, 'HISTORICAL_TIME_UNCONFIRMED');
  }
  const mandate = (pin) => historicalMandate(db, workspace, current.scope, pin, from, through);
  const deciding = review.decidingAppointments.map(mandate);
  requireFact(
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
  requireFact(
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
