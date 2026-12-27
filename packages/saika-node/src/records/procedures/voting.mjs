// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Deliberation and issuance: an individual decision, or a panel's deliberation, ballots, casting vote and decision.
import { isDeepStrictEqual } from 'node:util';

import { authorityPayloadDigest as digest } from '../../procedure-validation.mjs';
import { ApiError, requireValue, resourceRef } from '../../wire.mjs';
import { procedureRecord } from '../cases/procedure-records.mjs';

import { approvedByBallots, permitsCastingVote, tallyBallots } from './ballot-policy.mjs';
import { panelMembers } from './case-record.mjs';
import { issueDecision } from './issuance.mjs';
import { hasDecisionBasis, meritsReady, requireRecord, sameIds, unresolvedConflict } from './procedure-case.mjs';
import { hearingEligible } from './procedure-context.mjs';
import { individualMandates, mandated } from './procedure-mandates.mjs';
import { requiredAdvice } from './proposals.mjs';

/**
 * @typedef {import('./deliberation.mjs').DeliberationStore} DeliberationStore
 * @typedef {import('@sasakiuri/saika-protocol/v3').Appointment} Appointment
 * @typedef {import('@sasakiuri/saika-protocol/v3').SealedBallotCut} SealedBallotCut
 * @typedef {ReturnType<typeof votingContext>} VotingContext
 * @typedef {ReadonlyMap<string, SealedBallotCut['ballots'][number]>} Votes
 */

/**
 * OpenDeliberation and IssueDecision under an individual policy.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'OpenDeliberation'|'IssueDecision'>} c
 */
export function individualDecision(store, c) {
  const { w, actor, cmd, x, op, ctx, save, saveStatus, get } = c;
  const { current, policy, manifest } = ctx;
  const proposal = get('decision-proposals', x.proposalId);
  requireValue(hasDecisionBasis(proposal), 'DECISION_BASIS_REQUIRED');
  const cut = get('evidence-cuts', proposal.evidenceCutId);
  requireValue(
    proposal.expectedCaseRevision === current.caseRevision &&
      proposal.factsDigest === current.caseDigest &&
      proposal.procedurePolicyId === policy.policyId &&
      proposal.ruleManifestDigest === digest(manifest) &&
      proposal.evidenceCutDigest === cut.cutDigest,
    'PROPOSAL_STALE',
  );
  if (op === 'OpenDeliberation') {
    requireValue(
      x.panelId === null && x.authorityPolicyId === policy.policyId && x.evidenceCutDigest === cut.cutDigest,
      'INDIVIDUAL_MANDATE_REQUIRED',
    );
    return resourceRef('decision-proposals', proposal.proposalId);
  }
  const auth = x.authority;
  const app = individualMandates(store, w, actor, ctx).find((a) => a.appointmentId === auth.appointmentIds[0]);
  requireValue(
    auth.appointmentIds.length === 1 && app && app.generation === auth.individualAppointmentGeneration,
    'INDIVIDUAL_MANDATE_REQUIRED',
    403,
  );
  requireValue(
    auth.policyId === policy.policyId &&
      auth.policyRevision === policy.policyRevision &&
      auth.panelSnapshotId === null &&
      auth.ballotIds.length === 0 &&
      auth.castingVoteId === null &&
      auth.ballotCutId == null &&
      auth.ballotCutDigest == null &&
      auth.externalVerificationId === null &&
      sameIds(
        auth.consultationIds,
        requiredAdvice(store, w, ctx, proposal).map((row) => row.id),
      ),
    'AUTHORITY_CUT_INVALID',
  );
  return issueDecision(store, w, actor, cmd, ctx, proposal, [app.personId], save, saveStatus);
}

/**
 * OpenDeliberation of a panel.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'OpenDeliberation'>} c
 */
export function openPanelDeliberation(store, c) {
  const { w, x, id, ctx, save, get } = c;
  const { policy } = ctx;
  requireValue(x.panelId && x.authorityPolicyId === policy.policyId, 'PANEL_REQUIRED');
  const p = get('decision-proposals', x.proposalId),
    panel = get('panels', x.panelId);
  const record = {
    proposalId: p.proposalId,
    caseId: id,
    panelId: panel.panelId,
    panelRevision: panel.panelRevision,
    proposalDigest: p.proposalDigest,
    evidenceCutDigest: x.evidenceCutDigest,
    ballotRevision: '0',
    closedCutId: null,
  };
  requireValue(panel.evidenceCutDigest === x.evidenceCutDigest, 'EVIDENCE_CUT_STALE');
  panelFor(store, w, ctx, record);
  return save('deliberations', p.proposalId, 0, record);
}

/**
 * @param {Appointment[]} present
 * @param {'RecordBallot'|'RecordCastingVote'} operation
 */
function votingAppointment(present, personId, operation) {
  const appointment = present.find((member) => member.personId === personId);
  return appointment?.eligibleFunctions.includes(operation) ? appointment : undefined;
}

/** @typedef {import('@sasakiuri/saika-protocol/v3').AuthorityPolicy} AuthorityPolicy */

/** @param {AuthorityPolicy} policy */
function canSubmitBallot(policy, previous) {
  return !previous || policy.ballotReplacement === 'BEFORE_CLOSE';
}

/** @param {AuthorityPolicy} policy */
function allowsAbstention(policy) {
  return policy.abstentionHandling !== 'NOT_PERMITTED';
}

/** @param {AuthorityPolicy} policy */
function allowsDocumentedClose(policy) {
  return policy.outstandingBallots === 'ALLOW_DOCUMENTED_CLOSE';
}

function outstandingVoters(present, votes) {
  return present.map((member) => member.personId).filter((person) => !votes.has(person));
}

/**
 * RecordBallot, CloseBallot, RecordCastingVote and IssueDecision of a panel.
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'RecordBallot'|'CloseBallot'|'RecordCastingVote'|'IssueDecision'>} c
 */
export function panelVote(store, c) {
  const { w, actor, x, op, ctx, get } = c;
  const deliberation = op === 'IssueDecision' ? get('deliberations', x.proposalId) : c.deliberation;
  const context = votingContext(store, w, ctx, deliberation);
  const { panel, proposal, present } = context;
  const voting = op === 'RecordBallot' || op === 'RecordCastingVote';
  const active = voting ? votingAppointment(present, actor.personId, op) : undefined;
  if (voting) requireValue(active, 'NOT_PRESENT_ELIGIBLE', 403);
  if (op !== 'IssueDecision') {
    const request = op === 'RecordBallot' ? x.ballot : op === 'RecordCastingVote' ? x.castingVote : x;
    requireValue(
      request.panelId === panel.panelId &&
        request.panelRevision === panel.panelRevision &&
        ('decisionProposalDigest' in request ? request.decisionProposalDigest : request.proposalDigest) ===
          proposal.proposalDigest &&
        request.evidenceCutDigest === panel.evidenceCutDigest,
      'BALLOT_CUT_STALE',
    );
  }
  const votes = ballotsOf(store, w, deliberation);
  if (op === 'RecordBallot') return recordPanelBallot(c, context, active, votes);
  if (op === 'CloseBallot') return closePanelBallot(store, c, context, votes);

  const sealed = verifiedBallotCut(get, deliberation, context);
  if (op === 'RecordCastingVote') return recordCastingVote(c, panel, sealed);
  requireValue(op === 'IssueDecision', 'CAPABILITY_UNAVAILABLE', 503);
  return issuePanelDecision(store, c, context, sealed);
}

/**
 * @param {import('./procedure-operations.mjs').CaseCommand<'RecordBallot'>} c
 * @param {VotingContext} context
 * @param {Appointment} active
 * @param {Votes} votes
 */
function recordPanelBallot(c, { proposal }, active, votes) {
  const { actor, x, deliberation, ctx, save } = c;
  const { policy } = ctx;
  const ballot = x.ballot;
  requireValue(!deliberation.closedCutId, 'VOTING_CLOSED');
  const previous = votes.get(actor.personId);
  requireValue(
    (previous?.ballotId ?? null) === ballot.replacesBallotId && canSubmitBallot(policy, previous),
    'BALLOT_REPLACEMENT_DENIED',
  );
  requireValue(ballot.choice !== 'ABSTAIN' || allowsAbstention(policy), 'ABSTENTION_DENIED');
  save('ballots', ballot.ballotId, 1, {
    ...ballot,
    proposalDigest: proposal.proposalDigest,
    personId: actor.personId,
    appointmentId: active.appointmentId,
    appointmentGeneration: active.generation,
  });
  const next = String(BigInt(deliberation.ballotRevision) + 1n);
  return save('deliberations', proposal.proposalId, next, { ...deliberation, ballotRevision: next });
}

/**
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'CloseBallot'>} c
 * @param {VotingContext} context
 * @param {Votes} votes
 */
function closePanelBallot(store, c, { panel, proposal, present }, votes) {
  const { actor, x, commandId, id, deliberation, ctx, save } = c;
  const { policy } = ctx;
  requireValue(
    !deliberation.closedCutId && x.expectedBallotRevision === deliberation.ballotRevision,
    'BALLOT_REVISION_STALE',
  );
  const outstanding = outstandingVoters(present, votes).sort();
  if (outstanding.length) {
    requireValue(allowsDocumentedClose(policy) && x.outstandingReason, 'BALLOTS_OUTSTANDING');
  } else requireValue(x.outstandingReason === undefined, 'NO_OUTSTANDING_BALLOTS');
  const records = [...votes.values()]
    .sort((a, b) => (a.personId < b.personId ? -1 : 1))
    .map(({ ballotId, personId, appointmentId, appointmentGeneration, choice }) => ({
      ballotId,
      personId,
      appointmentId,
      appointmentGeneration,
      choice,
    }));
  /** @satisfies {Omit<SealedBallotCut, 'cutDigest'>} */
  const cut = {
    cutId: commandId,
    caseId: id,
    proposalId: proposal.proposalId,
    panelId: panel.panelId,
    panelRevision: panel.panelRevision,
    proposalDigest: proposal.proposalDigest,
    evidenceCutDigest: panel.evidenceCutDigest,
    ballotRevision: deliberation.ballotRevision,
    ballots: records,
    outstandingPersonIds: outstanding,
    outstandingReason: x.outstandingReason ?? null,
    closedAt: new Date(store.clock()).toISOString(),
    closedByPersonId: actor.personId,
  };
  const ref = save('ballot-cuts', commandId, 1, { ...cut, cutDigest: digest(cut) });
  save('deliberations', proposal.proposalId, BigInt(deliberation.ballotRevision) + 1n, {
    ...deliberation,
    closedCutId: commandId,
  });
  return ref;
}

/**
 * Both a casting vote and a decision require the same signed snapshot of the ordinary ballots.
 * @param {import('./procedure-operations.mjs').CheckedCase['get']} get
 * @param {import('@sasakiuri/saika-protocol/v3').DeliberationRecord} deliberation
 * @param {VotingContext} context
 */
function verifiedBallotCut(get, deliberation, { panel, proposal, present }) {
  requireValue(deliberation.closedCutId, 'BALLOT_NOT_CLOSED');
  /** @type {SealedBallotCut} */
  const cut = get('ballot-cuts', deliberation.closedCutId);
  const tally = tallyBallots(cut.ballots);
  const signed = cut.ballots.every((v) =>
    present.some(
      (a) =>
        a.personId === v.personId && a.appointmentId === v.appointmentId && a.generation === v.appointmentGeneration,
    ),
  );
  requireValue(
    signed && cut.proposalDigest === proposal.proposalDigest && cut.evidenceCutDigest === panel.evidenceCutDigest,
    'BALLOT_CUT_STALE',
  );
  return { cut, tally };
}

/**
 * @param {import('./procedure-operations.mjs').CaseCommand<'RecordCastingVote'>} c
 * @param {import('@sasakiuri/saika-protocol/v3').PanelSnapshot} panel
 * @param {ReturnType<typeof verifiedBallotCut>} sealed
 */
function recordCastingVote(c, panel, { cut, tally }) {
  const { actor, x, ctx, save } = c;
  const { policy } = ctx;
  const vote = x.castingVote;
  requireValue(
    vote.ballotCutId === cut.cutId &&
      vote.ballotCutDigest === cut.cutDigest &&
      permitsCastingVote(policy, tally, cut.outstandingPersonIds) &&
      panel.chairPersonId === actor.personId &&
      policy.ruleRefs.some((ref) => isDeepStrictEqual(ref, vote.ruleBasis)),
    'CASTING_VOTE_DENIED',
  );
  save('casting-votes', cut.cutId, 1, vote);
  return resourceRef('ballot-cuts', cut.cutId);
}

/**
 * @param {DeliberationStore} store
 * @param {import('./procedure-operations.mjs').CaseCommand<'IssueDecision'>} c
 * @param {VotingContext} context
 * @param {ReturnType<typeof verifiedBallotCut>} sealed
 */
function issuePanelDecision(store, c, { panel, proposal, present, eligible, advice }, { cut, tally }) {
  const { w, actor, cmd, x, ctx, save, saveStatus } = c;
  const { policy } = ctx;
  const auth = x.authority;
  requireValue(
    auth.individualAppointmentGeneration === undefined &&
      auth.ballotCutId === cut.cutId &&
      auth.ballotCutDigest === cut.cutDigest &&
      auth.panelSnapshotId === panel.panelId &&
      sameIds(
        auth.ballotIds,
        cut.ballots.map((v) => v.ballotId),
      ) &&
      sameIds(auth.appointmentIds, panel.memberAppointmentIds) &&
      auth.policyId === policy.policyId &&
      auth.policyRevision === policy.policyRevision &&
      !auth.externalVerificationId &&
      sameIds(
        auth.consultationIds,
        advice.map((row) => row.id),
      ),
    'AUTHORITY_CUT_INVALID',
  );
  const approved = approvedByBallots(policy, tally, { eligible: eligible.length, present: present.length });
  const tiedVote = procedureRecord(store.db, w, 'casting-votes', cut.cutId)?.value ?? null;
  requireValue((tiedVote?.castingVoteId ?? null) === auth.castingVoteId, 'CASTING_VOTE_MISMATCH');
  requireValue(tiedVote ? tiedVote.choice === 'YES' : approved, 'DECISION_NOT_APPROVED');
  return issueDecision(
    store,
    w,
    actor,
    cmd,
    ctx,
    proposal,
    cut.ballots.map((v) => v.personId),
    save,
    saveStatus,
  );
}

/** @param {DeliberationStore} store */
export function panelFor(store, w, ctx, deliberation) {
  const p = requireRecord(store, w, 'panels', deliberation.panelId).value;
  requireValue(
    p.caseId === ctx.current.caseId &&
      p.panelRevision === deliberation.panelRevision &&
      p.policyRevision === ctx.policy.policyRevision,
    'PANEL_REVISION_STALE',
  );
  const proposal = requireRecord(store, w, 'decision-proposals', deliberation.proposalId).value;
  requireValue(hasDecisionBasis(proposal), 'DECISION_BASIS_REQUIRED');
  requireValue(
    proposal.proposalDigest === deliberation.proposalDigest &&
      proposal.expectedCaseRevision === ctx.current.caseRevision &&
      proposal.evidenceCutDigest === p.evidenceCutDigest &&
      proposal.ruleManifestDigest === digest(ctx.manifest),
    'DELIBERATION_STALE',
  );
  return { panel: p, proposal, ...panelMembers(store, w, ctx.current.scope, ctx.policy, p) };
}

/** @param {DeliberationStore} store */
export function votingContext(store, w, ctx, deliberation) {
  const { panel, proposal, present, eligible } = panelFor(store, w, ctx, deliberation);
  return { panel, proposal, present, eligible, advice: requiredAdvice(store, w, ctx, proposal) };
}

/** @param {DeliberationStore} store */
export function ballotsOf(store, w, meeting) {
  const events = store.db
    .prepare(
      "SELECT record FROM procedure_records WHERE workspace=? AND case_id=? AND kind='ballots' AND json_extract(record,'$.proposalDigest')=? AND json_extract(record,'$.panelRevision')=? AND json_extract(record,'$.panelId')=? ORDER BY rowid",
    )
    .all(w, meeting.caseId, meeting.proposalDigest, meeting.panelRevision, meeting.panelId)
    .map((row) => JSON.parse(/** @type {string} */ (row.record)));
  return new Map(events.map((v) => [v.personId, v]));
}

/** @param {DeliberationStore} store */
export function deliberationViewer(store, w, actor, ctx, meeting) {
  const { policy, current } = ctx;
  const votes = ballotsOf(store, w, meeting);
  const own = votes.get(actor.personId);
  const panel = requireRecord(store, w, 'panels', meeting.panelId).value;
  const viewer = {
    personId: actor.personId,
    attendance: {
      panelRevision: panel.panelRevision,
      recordedPresent: panel.presentPersonIds.includes(actor.personId),
      recused: panel.recusedPersonIds.includes(actor.personId),
      presentCount: panel.presentPersonIds.length,
    },
    myBallot: own ? { ballotId: own.ballotId, choice: own.choice } : null,
    canVote: false,
    canClose: false,
    allowAbstain: allowsAbstention(policy),
    requiresOutstandingReason: false,
    closedBallotIds: [],
  };
  if (meeting.closedCutId) {
    viewer.closedBallotIds = requireRecord(store, w, 'ballot-cuts', meeting.closedCutId)
      .value.ballots.map((ballot) => ballot.ballotId)
      .sort();
  } else if (
    !store.readOnly &&
    hearingEligible(ctx) &&
    meritsReady(store, w, current) &&
    !unresolvedConflict(store, w, current.caseId, actor.personId)
  ) {
    try {
      const { present } = votingContext(store, w, ctx, meeting);
      const active = votingAppointment(present, actor.personId, 'RecordBallot');
      viewer.canVote = Boolean(active) && canSubmitBallot(policy, own);
      const outstanding = outstandingVoters(present, votes).length > 0;
      viewer.canClose =
        mandated(store, w, actor.personId, current.scope, policy, 'CloseBallot') &&
        (!outstanding || allowsDocumentedClose(policy));
      viewer.requiresOutstandingReason = viewer.canClose && outstanding;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409) throw error;
    }
  }
  return { ...meeting, viewer };
}
