// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

export async function issuePanelRuling({
  caseId,
  routed,
  cut,
  policy,
  proposal,
  members,
  official,
  previousAuthority,
  refs,
  example,
  seal,
  actOn,
  read,
  send,
  command,
  acted,
  saveGrants,
}) {
  const act = actOn(caseId);
  const [appointment, secondMember] = members;
  const { snapshot } = example('ConstitutePanel');
  Object.assign(snapshot, {
    panelId: randomUUID(),
    caseId,
    procedurePolicyId: policy.policyId,
    memberAppointmentIds: [appointment.appointmentId, secondMember.appointmentId],
    presentPersonIds: [appointment.personId, secondMember.personId],
    chairPersonId: appointment.personId,
    conflictReviewedPersonIds: [appointment.personId, secondMember.personId],
    evidenceCutDigest: cut.cutDigest,
    policyRevision: policy.policyRevision,
    appointmentGenerations: [appointment, secondMember].map(({ appointmentId, generation }) => ({
      appointmentId,
      generation,
    })),
  });
  seal(snapshot, 'panelDigest');
  await act('ConstitutePanel', { snapshot, constitutionEvidence: refs });
  await act('OpenDeliberation', {
    caseId,
    panelId: snapshot.panelId,
    authorityPolicyId: policy.policyId,
    evidenceCutDigest: cut.cutDigest,
    proposalId: proposal.proposalId,
  });
  const ballot = {
    ...example('RecordBallot').ballot,
    ballotId: randomUUID(),
    panelId: snapshot.panelId,
    panelRevision: snapshot.panelRevision,
    decisionProposalDigest: proposal.proposalDigest,
    evidenceCutDigest: cut.cutDigest,
    choice: 'NO',
  };
  await act('RecordBallot', { ballot });
  const yes = { ...ballot, ballotId: randomUUID(), choice: 'YES', replacesBallotId: ballot.ballotId };
  await act('RecordBallot', { ballot: yes });
  saveGrants({ ...official, principalId: randomUUID(), personId: secondMember.personId, caseIds: official.caseIds });
  const secondVote = { ...ballot, ballotId: randomUUID(), choice: 'YES' };
  await act('RecordBallot', { ballot: secondVote });
  saveGrants(official);
  const closing = {
    ...example('CloseBallot'),
    proposalId: proposal.proposalId,
    panelId: snapshot.panelId,
    panelRevision: snapshot.panelRevision,
    proposalDigest: proposal.proposalDigest,
    evidenceCutDigest: cut.cutDigest,
    expectedBallotRevision: '3',
  };
  const ballotCut = await read(await act('CloseBallot', closing));
  assert.deepEqual(ballotCut.ballots.map((b) => b.ballotId).sort(), [yes.ballotId, secondVote.ballotId].sort());
  assert.equal(
    (
      await send({
        ...command('RecordBallot', { ballot: { ...yes, ballotId: randomUUID(), replacesBallotId: yes.ballotId } }),
        targetId: caseId,
      })
    ).status,
    409,
  );
  const issue = command('IssueDecision', {
    proposalId: proposal.proposalId,
    proposalDigest: proposal.proposalDigest,
    expectedCaseRevision: routed.caseRevision,
    expectedDecisionHeadId: null,
    authority: {
      policyId: policy.policyId,
      policyRevision: policy.policyRevision,
      appointmentIds: snapshot.memberAppointmentIds,
      panelSnapshotId: snapshot.panelId,
      ballotIds: [yes.ballotId, secondVote.ballotId],
      ballotCutId: ballotCut.cutId,
      ballotCutDigest: ballotCut.cutDigest,
      castingVoteId: null,
      consultationIds: [],
      externalVerificationId: null,
    },
  });
  issue.targetId = caseId;
  const reusedAuthority = await send({
    ...issue,
    commandId: randomUUID(),
    payload: { ...issue.payload, authority: previousAuthority },
  });
  assert.equal(reusedAuthority.body.code, 'AUTHORITY_CUT_INVALID');
  const decision = await read(await acted(issue));
  assert.deepEqual(decision.decidedByPersonIds.toSorted(), [appointment.personId, secondMember.personId].toSorted());
  assert.equal(decision.authority.ballotCutDigest, ballotCut.cutDigest);
  return { decision, issue };
}
