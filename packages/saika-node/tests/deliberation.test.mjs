// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID as id } from 'node:crypto';
import test from 'node:test';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { validateRecord } from '../src/wire.mjs';

import { fixtureTime, setup, sample } from './support/deliberation.mjs';

// Read-side fixtures include records the current command handlers would never write.
function insertStoredRecord(f, kind, recordId, record) {
  f.db
    .prepare(
      'INSERT INTO procedure_records (workspace,case_id,kind,id,version,actor,entered_at,record) VALUES (?,?,?,?,1,?,?,?)',
    )
    .run(
      f.workspace,
      f.caseId,
      kind,
      recordId,
      f.officials[0].personId,
      new Date(fixtureTime).toISOString(),
      JSON.stringify(record),
    );
}

test('routing may defer admission but evidence cannot be frozen yet', (t) => {
  const f = setup(t);
  f.apply('RouteCase', {
    caseId: f.caseId,
    expectedCaseRevision: '1',
    policyId: f.policy.policyId,
    bodyId: null,
    routeReason: 'Documented event jurisdiction',
    admissibility: 'UNDECIDED',
  });
  assert.throws(() => f.freeze(), { code: 'CASE_NOT_ADMITTED' });
});

test('assigned officials route a private receipt, replace one ordinary vote, close independently and issue the pinned administrative decision', (t) => {
  const f = setup(t);
  assert.deepEqual(f.store.list(f.workspace, f.officials[0], 'cases', null, 10), [f.caseId]);
  assert.deepEqual(f.store.list(f.workspace, { ...f.officials[0], caseIds: [] }, 'cases', null, 10), []);
  const invalid = {
    schemaVersion: '3.0',
    commandId: id(),
    workspaceId: f.workspace,
    targetId: id(),
    expiresAt: new Date(Date.now() + 60000).toISOString(),
    operation: 'RouteCase',
    payload: { ...sample('RouteCase'), caseId: f.caseId, policyId: f.policy.policyId },
  };
  assert.throws(() => f.store.apply(f.workspace, f.officials[0], invalid), { code: 'COMMAND_TARGET_MISMATCH' });
  const v = f.open(),
    [a, b] = f.officials;
  const old = v.vote(a, 'NO');
  assert.throws(() => v.close(1), { code: 'BALLOTS_OUTSTANDING' });
  assert.throws(() => v.vote({ ...a, principalId: id() }, 'YES'), { code: 'BALLOT_REPLACEMENT_DENIED' });
  const second = v.vote(b, 'YES'),
    first = v.vote(a, 'YES', old);
  assert.throws(() => v.close(2), { code: 'BALLOT_REVISION_STALE' });
  const seal = v.close(3);
  assert.deepEqual(seal.ballots.map((v) => v.ballotId).sort(), [first, second].sort());
  assert.deepEqual(seal.outstandingPersonIds, []);
  assert.equal(seal.closedByPersonId, f.officials[2].personId);
  assert.throws(() => v.vote(b, 'NO', second), { code: 'VOTING_CLOSED' });
  assert.throws(() => v.issue(seal, [old, second]), { code: 'AUTHORITY_CUT_INVALID' });
  const decision = v.issue(seal, [first, second]);
  assert.equal(decision.recordedByPersonId, f.officials[2].personId);
  assert.deepEqual(decision.decidedByPersonIds.sort(), [a.personId, b.personId].sort());
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).decisionHeadId, decision.decisionId);
  assert.equal(f.store.get(f.workspace, a, 'decision-status', decision.decisionId).effectStatus, 'PENDING');
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM procedure_records WHERE kind='decision-outbox'").get().n, 1);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM procedure_records WHERE kind='ballots'").get().n, 3);
  assert.equal(f.cases.get(f.workspace, f.clerk, f.caseId).decisionHeadId, null);
});
test('the panel checks attendance before stale votes and requires a sealed cut before casting or issuing', (t) => {
  const f = setup(t);
  const meeting = f.open();
  const [first, second, closer] = f.officials;
  const stale = {
    ballot: {
      ballotId: id(),
      panelId: id(),
      panelRevision: meeting.snapshot.panelRevision,
      evidenceCutDigest: meeting.cut.cutDigest,
      decisionProposalDigest: meeting.p.proposalDigest,
      choice: 'YES',
      comment: null,
      replacesBallotId: null,
    },
  };
  assert.throws(() => f.apply('RecordBallot', stale, closer), { code: 'NOT_PRESENT_ELIGIBLE', status: 403 });
  assert.throws(() => f.apply('RecordBallot', stale, first), { code: 'BALLOT_CUT_STALE', status: 409 });

  const votes = [meeting.vote(second, 'NO'), meeting.vote(first, 'YES')];
  const unsealed = { cutId: id(), cutDigest: meeting.cut.cutDigest };
  assert.throws(() => meeting.casting(unsealed), { code: 'BALLOT_NOT_CLOSED' });
  assert.throws(() => meeting.issue(unsealed, votes), { code: 'BALLOT_NOT_CLOSED' });

  const { cutDigest, ...cut } = meeting.close(2);
  assert.equal(cutDigest, digest(cut));
  assert.deepEqual(
    cut.ballots.map((ballot) => ballot.personId),
    [first.personId, second.personId].sort(),
  );
  assert.deepEqual(cut.ballots.map((ballot) => ballot.ballotId).sort(), votes.sort());
});

test('the desk reports a missing proposal when checking voting eligibility', (t) => {
  const f = setup(t);
  const { viewer: _viewer, ...meeting } = f.open().d;
  const proposalId = id();
  insertStoredRecord(f, 'deliberations', proposalId, { ...meeting, proposalId });
  assert.throws(() => f.store.get(f.workspace, f.officials[0], 'deliberations', proposalId), {
    code: 'NOT_FOUND',
    status: 404,
  });
});

test('opening and sealing a ballot only exposes the authenticated voter’s choice to the desk', (t) => {
  const f = setup(t);
  const [first, second, closer] = f.officials;
  const meeting = f.open();
  const view = (actor) => f.store.get(f.workspace, actor, 'deliberations', meeting.p.proposalId).viewer;
  const firstVote = meeting.vote(first, 'NO');
  assert.deepEqual(view(first).myBallot, { ballotId: firstVote, choice: 'NO' });
  assert.deepEqual(view(second).attendance, {
    panelRevision: '1',
    recordedPresent: true,
    recused: false,
    presentCount: 2,
  });
  assert.deepEqual(view(closer).attendance, {
    panelRevision: '1',
    recordedPresent: false,
    recused: false,
    presentCount: 2,
  });
  assert.equal(view(second).canVote, true);
  assert.equal(view(second).myBallot, null);
  assert.deepEqual(view(second).closedBallotIds, []);
  assert.equal(view(closer).canClose, false);
  assert.equal(view(closer).canVote, false);
  assert.throws(() => view({ ...second, caseIds: [] }), { status: 404 });
  const secondVote = meeting.vote(second, 'YES');
  const replacement = meeting.vote(first, 'YES', firstVote);
  assert.equal(view(closer).canClose, true);
  f.register({ ...f.appointments[2], generation: '2', eligibleFunctions: ['CloseBallot'] });
  const sealed = meeting.close(3);
  const ids = [replacement, secondVote].sort();
  assert.deepEqual(sealed.closedBallotIds, ids);
  assert.equal(Object.hasOwn(sealed, 'ballots'), false);
  assert.equal(Object.hasOwn(sealed, 'outstandingPersonIds'), false);
  assert.deepEqual(view(first).closedBallotIds, ids);
  assert.deepEqual(view(first).myBallot, { ballotId: replacement, choice: 'YES' });
  assert.equal(view(closer).canClose, false);
  assert.equal(view(second).canVote, false);
});
test('the desk shows the voting and closing options that the panel can exercise', (t) => {
  const f = setup(t, { ballotReplacement: 'FORBIDDEN', abstentionHandling: 'NOT_PERMITTED' });
  const [first, second, closer] = f.officials;
  const meeting = f.open();
  const view = (actor) => f.store.get(f.workspace, actor, 'deliberations', meeting.p.proposalId).viewer;
  assert.equal(view(closer).canVote, false);
  assert.throws(() => meeting.vote(closer, 'YES'), { code: 'NOT_PRESENT_ELIGIBLE' });
  assert.equal(view(first).allowAbstain, false);
  assert.throws(() => meeting.vote(first, 'ABSTAIN'), { code: 'ABSTENTION_DENIED' });
  const vote = meeting.vote(first, 'YES');
  assert.equal(view(first).canVote, false);
  assert.throws(() => meeting.vote(first, 'ABSTAIN', vote), { code: 'BALLOT_REPLACEMENT_DENIED' });
  assert.equal(view(closer).canClose, false);
  assert.equal(view(closer).requiresOutstandingReason, false);
  assert.throws(() => meeting.close(1, 'Time elapsed'), { code: 'BALLOTS_OUTSTANDING' });
  meeting.vote(second, 'YES');
  assert.equal(view(closer).canClose, true);
  assert.throws(() => meeting.close(2, 'Time elapsed'), { code: 'NO_OUTSTANDING_BALLOTS' });
  meeting.close(2);
});

test('the desk allows abstention, replacement and documented early closure when authorized', (t) => {
  const f = setup(t, {
    ballotReplacement: 'BEFORE_CLOSE',
    abstentionHandling: 'COUNT_IN_DENOMINATOR',
    outstandingBallots: 'ALLOW_DOCUMENTED_CLOSE',
  });
  const [first, , closer] = f.officials;
  const meeting = f.open();
  const view = (actor) => f.store.get(f.workspace, actor, 'deliberations', meeting.p.proposalId).viewer;
  assert.equal(view(first).allowAbstain, true);
  const vote = meeting.vote(first, 'ABSTAIN');
  assert.equal(view(first).canVote, true);
  meeting.vote(first, 'YES', vote);
  assert.equal(view(closer).canClose, true);
  assert.equal(view(closer).requiresOutstandingReason, true);
  assert.throws(() => meeting.close(2), { code: 'BALLOTS_OUTSTANDING' });
  meeting.close(2, 'Time elapsed');
  assert.equal(view(first).canVote, false);
});

test('a tied cut accepts only the authorized chair casting record and keeps it separate from ordinary ballots', (t) => {
  const f = setup(t),
    v = f.open(),
    [a, b] = f.officials;
  const votes = [v.vote(a, 'YES'), v.vote(b, 'NO')],
    seal = v.close(2);
  assert.throws(() => v.issue(seal, votes), { code: 'DECISION_NOT_APPROVED' });
  assert.throws(() => v.casting(seal, b), { code: 'CASTING_VOTE_DENIED' });
  const casting = v.casting(seal);
  assert.throws(() => v.issue(seal, votes), { code: 'CASTING_VOTE_MISMATCH' });
  assert.equal(v.issue(seal, votes, casting).authority.castingVoteId, casting);
});
test('a permitted abstention can be excluded from the majority without dropping the voter from the record', (t) => {
  const f = setup(t, { abstentionHandling: 'EXCLUDE_IF_RULE_PERMITS' });
  const meeting = f.open();
  const [first, second] = f.officials;
  const votes = [meeting.vote(first, 'YES'), meeting.vote(second, 'ABSTAIN')];
  const decision = meeting.issue(meeting.close(2), votes);
  assert.deepEqual(decision.decidedByPersonIds.sort(), [first.personId, second.personId].sort());
});

test('excluding abstentions cannot turn zero votes into a tie or authorize a decision', (t) => {
  const f = setup(t, { abstentionHandling: 'EXCLUDE_IF_RULE_PERMITS' });
  const meeting = f.open();
  const votes = f.officials.slice(0, 2).map((actor) => meeting.vote(actor, 'ABSTAIN'));
  const seal = meeting.close(2);
  assert.throws(() => meeting.casting(seal), { code: 'CASTING_VOTE_DENIED' });
  assert.throws(() => meeting.issue(seal, votes), { code: 'DECISION_NOT_APPROVED' });
});

test('a documented close lists absent votes explicitly and never treats silence as approval', (t) => {
  const f = setup(t, { outstandingBallots: 'ALLOW_DOCUMENTED_CLOSE', majorityBasis: 'PRESENT_ELIGIBLE' }),
    v = f.open();
  const vote = v.vote(f.officials[0], 'YES');
  assert.throws(() => v.close(1), { code: 'BALLOTS_OUTSTANDING' });
  const seal = v.close(1, 'Ordinary voting window expired');
  assert.deepEqual(seal.outstandingPersonIds, [f.officials[1].personId]);
  assert.throws(() => v.issue(seal, [vote]), { code: 'DECISION_NOT_APPROVED' });
});
test('fresh evidence invalidates deliberation, a conflict holds participation, and a member cannot resolve their own eligibility', (t) => {
  const f = setup(t),
    v = f.open();
  const votes = [v.vote(f.officials[0], 'YES'), v.vote(f.officials[1], 'YES')],
    seal = v.close(2);
  const cmd = {
    commandId: id(),
    operation: 'RecordPartySubmission',
    payload: { ...sample('RecordPartySubmission'), caseId: f.caseId, expectedCaseRevision: '2' },
  };
  f.entries.append(f.workspace, f.clerk, cmd, Buffer.from(JSON.stringify(cmd)));
  assert.throws(() => v.issue(seal, votes), { code: 'DELIBERATION_STALE' });
  assert.throws(() => f.freeze(), { code: 'EVIDENCE_LIST_INCOMPLETE' });
  f.apply(
    'RecordConflictDeclaration',
    {
      caseId: f.caseId,
      appointmentId: f.appointments[0].appointmentId,
      relationship: 'Disclosed affiliation',
      evidenceRefs: [],
    },
    f.officials[0],
  );
  const { id: declarationId } = f.db.prepare("SELECT id FROM procedure_records WHERE kind='conflicts'").get();
  const resolution = {
    declarationId,
    authorityPolicyId: f.policy.policyId,
    outcome: 'NOT_RECUSED',
    reason: 'Reviewed',
    evidenceRefs: [f.evidence],
  };
  assert.throws(() => f.apply('ResolveConflictDeclaration', resolution), { code: 'CONFLICT_REVIEW_REQUIRED' });
  f.apply('ResolveConflictDeclaration', resolution, f.officials[1]);
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision, '5');
});
test('a referral proposal requires stated findings, reasoning and an identifiable adopted clause', (t) => {
  const f = setup(t);
  f.route();
  const cut = f.freeze();
  for (const field of ['findings', 'reasoning']) {
    assert.throws(
      () =>
        f.proposal(cut, (p) => {
          p[field] = '　 ';
        }),
      { code: 'DECISION_BASIS_REQUIRED' },
    );
  }
  for (const field of ['edition', 'clause']) {
    const ref = { ...f.policy.ruleRefs[0], [field]: '　 ' };
    const incomplete = setup(t, { ruleRefs: [ref] });
    incomplete.route();
    const frozen = incomplete.freeze();
    assert.throws(() => incomplete.proposal(frozen), { code: 'DECISION_BASIS_REQUIRED' });
  }
  assert.throws(
    () =>
      f.proposal(cut, (p) => {
        p.ruleRefs = [{ ...p.ruleRefs[0], clause: 'Unadopted clause' }];
      }),
    { code: 'PROPOSAL_POLICY_MISMATCH' },
  );
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).decisionHeadId, null);
  assert.deepEqual(f.store.list(f.workspace, f.officials[0], 'decision-proposals', null, 10), []);
  const proposal = f.proposal(cut);
  const meeting = f.convene(cut, proposal, f.panel(cut));
  const votes = [meeting.vote(f.officials[0], 'YES'), meeting.vote(f.officials[1], 'YES')];
  const ruling = meeting.issue(meeting.close(2), votes);
  assert.equal(ruling.proposal.reasoning, proposal.reasoning);
  assert.deepEqual(ruling.proposal.ruleRefs, f.policy.ruleRefs);
});

test('drafting checks the adopted policy references after the evidence and case digests', (t) => {
  const f = setup(t);
  f.route();
  const cut = f.freeze();
  for (const change of [
    { procedurePolicyId: id() },
    { noticePolicyId: id() },
    { appealPolicyId: id() },
    { ruleManifestDigest: digest({}) },
  ]) {
    assert.throws(() => f.proposal(cut, (p) => Object.assign(p, change)), { code: 'PROPOSAL_POLICY_MISMATCH' });
  }
  assert.throws(
    () =>
      f.proposal(cut, (p) => {
        p.factsDigest = digest({});
        p.noticePolicyId = id();
      }),
    { code: 'PROPOSAL_STALE' },
  );
  assert.deepEqual(f.store.list(f.workspace, f.officials[0], 'decision-proposals', null, 10), []);
  assert.equal(f.proposal(cut).procedurePolicyId, f.policy.policyId);
});

test('a new appointment generation, mandatory missing advice and unauthorized effect targets each stop newly issued decisions', (t) => {
  const f = setup(t, { requiredConsultationRoles: ['TECHNICAL_DELEGATE'] });
  f.route();
  const cut = f.freeze();
  assert.throws(
    () =>
      f.proposal(cut, (p) => {
        p.affectedTargets[0].ownerEpoch = id();
      }),
    { code: 'EFFECT_UNAVAILABLE' },
  );
  assert.throws(
    () =>
      f.proposal(cut, (p) => {
        p.effects[0].kind = 'SET_ENTRY_STATUS';
        p.effects[0].payload = { entryId: id(), status: 'REVIEW_REQUIRED' };
      }),
    { code: 'EFFECT_UNAVAILABLE' },
  );
  const h = setup(t, { requiredConsultationRoles: ['TECHNICAL_DELEGATE'] }),
    missing = h.open();
  assert.throws(() => missing.vote(h.officials[0], 'YES'), { code: 'CONSULTATION_MISSING' });
  const g = setup(t),
    v = g.open();
  const votes = v.snapshot.presentPersonIds.map((_, i) => v.vote(g.officials[i], 'YES')),
    seal = v.close(2);
  g.register({ ...g.appointments[1], generation: '1' });
  assert.throws(() => v.issue(seal, votes), { code: 'APPOINTMENT_GENERATION_STALE' });
});

test('a recorded recusal permits a documented replacement and only a fresh ruling on the reviewed case', (t) => {
  const f = setup(t);
  const [chair, outgoing, incoming] = f.officials;
  const hearing = f.open();
  const oldVotes = [hearing.vote(chair, 'YES'), hearing.vote(outgoing, 'YES')];
  const sealed = hearing.close(2);
  f.apply(
    'RecordConflictDeclaration',
    {
      caseId: f.caseId,
      appointmentId: f.appointments[1].appointmentId,
      relationship: 'I am affiliated with a party to this referral.',
      evidenceRefs: [f.evidence],
    },
    outgoing,
  );
  const declaration = f.db.prepare("SELECT id FROM procedure_records WHERE kind='conflicts'").get();
  const resolution = {
    declarationId: declaration.id,
    authorityPolicyId: f.policy.policyId,
    outcome: 'RECUSED',
    reason: 'A different appointed reviewer must hear this case.',
    evidenceRefs: [f.evidence],
  };
  assert.throws(() => f.apply('ResolveConflictDeclaration', resolution, outgoing), {
    code: 'CONFLICT_REVIEW_REQUIRED',
  });
  f.apply('ResolveConflictDeclaration', resolution, chair);
  assert.throws(() => hearing.issue(sealed, oldVotes), { code: 'DELIBERATION_STALE' });
  const reviewed = f.freeze();
  assert.notEqual(reviewed.caseDigest, hearing.cut.caseDigest);
  const replacement = {
    panelId: hearing.snapshot.panelId,
    expectedPanelRevision: hearing.snapshot.panelRevision,
    oldAppointmentId: f.appointments[1].appointmentId,
    newAppointmentId: f.appointments[2].appointmentId,
    reason: 'Replace the recused member with the separately appointed reviewer.',
    evidenceRefs: [f.evidence],
  };
  const changed = f.get(f.apply('ReplacePanelMember', replacement));
  const records = f.db
    .prepare('SELECT person, source_command FROM procedure_commands WHERE case_id=? ORDER BY rowid')
    .all(f.caseId)
    .map(({ person, source_command }) => ({ person, ...JSON.parse(Buffer.from(source_command)) }));
  const recorded = records.filter((item) =>
    ['RecordConflictDeclaration', 'ResolveConflictDeclaration', 'ReplacePanelMember'].includes(item.operation),
  );
  assert.deepEqual(
    recorded.map((item) => [item.operation, item.person]),
    [
      ['RecordConflictDeclaration', outgoing.personId],
      ['ResolveConflictDeclaration', chair.personId],
      ['ReplacePanelMember', chair.personId],
    ],
  );
  assert.deepEqual(recorded[1].payload, resolution);
  assert.deepEqual(recorded[2].payload, replacement);
  assert.deepEqual(changed.presentPersonIds, [chair.personId]);
  assert.deepEqual(changed.conflictReviewedPersonIds, [chair.personId]);
  const people = [chair.personId, incoming.personId];
  function confirmAttendance(cut) {
    const { panelDigest: _panelDigest, ...data } = {
      ...changed,
      panelRevision: '3',
      presentPersonIds: people,
      conflictReviewedPersonIds: people,
      evidenceCutDigest: cut.cutDigest,
    };
    return f.get(
      f.apply('ConstitutePanel', {
        snapshot: { ...data, panelDigest: digest(data) },
        constitutionEvidence: [f.evidence],
      }),
    );
  }
  assert.throws(() => confirmAttendance(hearing.cut), { code: 'PANEL_CUT_INVALID' });
  const confirmed = confirmAttendance(reviewed);
  const proposal = f.proposal(reviewed);
  const renewed = f.convene(reviewed, proposal, confirmed);
  assert.throws(() => renewed.vote(outgoing, 'YES'), { code: 'CONFLICT_REVIEW_REQUIRED' });
  assert.throws(() => renewed.close(0), { code: 'BALLOTS_OUTSTANDING' });
  const votes = [renewed.vote(chair, 'YES'), renewed.vote(incoming, 'YES')];
  const approved = renewed.close(2);
  assert.throws(() => renewed.issue(approved, oldVotes), { code: 'AUTHORITY_CUT_INVALID' });
  const ruling = renewed.issue(approved, votes);
  assert.deepEqual(ruling.decidedByPersonIds.toSorted(), people.toSorted());
  assert.equal(ruling.proposal.evidenceCutDigest, reviewed.cutDigest);
  assert.deepEqual(f.store.get(f.workspace, chair, 'ballot-cuts', sealed.cutId), sealed);
  assert.deepEqual(f.store.get(f.workspace, chair, 'panels', changed.panelId, '1'), hearing.snapshot);
});

test('replacement records the vacancy without guessing attendance and a prior panel cannot issue on its sealed votes', (t) => {
  const f = setup(t),
    v = f.open();
  const votes = [v.vote(f.officials[0], 'YES'), v.vote(f.officials[1], 'YES')],
    seal = v.close(2);
  const changed = f.get(
    f.apply('ReplacePanelMember', {
      panelId: v.snapshot.panelId,
      expectedPanelRevision: v.snapshot.panelRevision,
      oldAppointmentId: f.appointments[1].appointmentId,
      newAppointmentId: f.appointments[2].appointmentId,
      reason: 'Recorded replacement appointment',
      evidenceRefs: [f.evidence],
    }),
  );
  assert.deepEqual(changed.presentPersonIds, [f.officials[0].personId]);
  const incoming = f.store.get(f.workspace, f.officials[2], 'deliberations', v.p.proposalId).viewer;
  assert.deepEqual(incoming.attendance, {
    panelRevision: '2',
    recordedPresent: false,
    recused: false,
    presentCount: 1,
  });
  assert.equal(incoming.canVote, false);
  assert.deepEqual(
    f.store.get(f.workspace, f.officials[0], 'panels', v.snapshot.panelId, v.snapshot.panelRevision),
    v.snapshot,
  );
  assert.throws(() => f.store.get(f.workspace, f.officials[0], 'panels', v.snapshot.panelId, '992'), {
    code: 'NOT_FOUND',
  });
  assert.deepEqual(changed.conflictReviewedPersonIds, [f.officials[0].personId]);
  assert.throws(() => v.issue(seal, votes), { code: 'PANEL_REVISION_STALE' });
});

test('the successor reviews the pending case after a term expires and issues only on newly cast ballots', (t) => {
  const f = setup(t, { tiePolicy: 'NO_DECISION' });
  const [chair, outgoing, incoming] = f.officials;
  const ends = fixtureTime + 1000;
  const expiring = { ...f.appointments[1], generation: '1', validUntil: new Date(ends).toISOString() };
  f.register(expiring);
  f.appointments[1] = expiring;
  const hearing = f.open();
  const oldBallots = [hearing.vote(chair, 'YES'), hearing.vote(outgoing, 'NO')];
  const oldSeal = hearing.close(2);
  assert.throws(() => hearing.casting(oldSeal), { code: 'CASTING_VOTE_DENIED' });
  assert.throws(() => hearing.issue(oldSeal, oldBallots), { code: 'DECISION_NOT_APPROVED' });
  const current = () => f.entries.getCase(f.workspace, f.clerk, f.caseId);
  const pending = current();
  f.store.clock = () => ends;
  assert.throws(() => f.store.get(f.workspace, outgoing, 'cases', f.caseId), { code: 'MANDATE_REQUIRED' });
  assert.throws(() => hearing.issue(oldSeal, oldBallots), { code: 'APPOINTMENT_GENERATION_STALE' });
  assert.deepEqual(current(), pending);
  assert.equal(pending.decisionHeadId, null);
  assert.deepEqual(f.store.get(f.workspace, incoming, 'cases', f.caseId), pending);
  const replacement = {
    panelId: hearing.snapshot.panelId,
    expectedPanelRevision: hearing.snapshot.panelRevision,
    oldAppointmentId: expiring.appointmentId,
    newAppointmentId: f.appointments[2].appointmentId,
    reason: 'Original term expired before a ruling. The new appointee will review the pending referral.',
    evidenceRefs: [f.evidence],
  };
  const elsewhere = {
    ...f.appointments[2],
    appointmentId: id(),
    scope: { ...f.scope, coverage: 'EVENTS', eventIds: [id()] },
  };
  f.register(elsewhere);
  assert.throws(() => f.apply('ReplacePanelMember', { ...replacement, newAppointmentId: elsewhere.appointmentId }), {
    code: 'APPOINTMENT_GENERATION_STALE',
  });
  // A later register entry for the same office cannot change who attended the old panel.
  f.register({
    ...expiring,
    generation: '2',
    personId: id(),
    validFrom: expiring.validUntil,
    validUntil: f.appointments[2].validUntil,
  });
  const changed = f.get(f.apply('ReplacePanelMember', replacement));
  assert.equal(changed.presentPersonIds.includes(incoming.personId), false);
  assert.throws(() => hearing.issue(oldSeal, oldBallots), { code: 'PANEL_REVISION_STALE' });
  const people = [chair.personId, incoming.personId];
  const { panelDigest: _panelDigest, ...attended } = {
    ...changed,
    panelRevision: '3',
    conflictReviewedPersonIds: people,
    presentPersonIds: people,
  };
  const affirmed = f.get(
    f.apply('ConstitutePanel', {
      snapshot: { ...attended, panelDigest: digest(attended) },
      constitutionEvidence: [f.evidence],
    }),
  );
  const proposal = f.proposal(hearing.cut);
  const renewed = f.convene(hearing.cut, proposal, affirmed);
  const view = f.store.get(f.workspace, incoming, 'deliberations', proposal.proposalId).viewer;
  assert.equal(view.myBallot, null);
  assert.equal(view.canVote, true);
  assert.equal(view.attendance.panelRevision, '3');
  assert.throws(() => renewed.close(0), { code: 'BALLOTS_OUTSTANDING' });
  const fresh = [renewed.vote(chair, 'YES'), renewed.vote(incoming, 'YES')];
  const cut = renewed.close(2);
  assert.throws(() => renewed.issue(cut, oldBallots), { code: 'AUTHORITY_CUT_INVALID' });
  const ruling = renewed.issue(cut, fresh);
  assert.deepEqual(ruling.decidedByPersonIds.toSorted(), people.toSorted());
  assert.deepEqual(ruling.authority.ballotIds.toSorted(), fresh.toSorted());
  assert.equal(ruling.proposal.evidenceCutDigest, hearing.cut.cutDigest);
  assert.equal(current().receiptNumber, pending.receiptNumber);
  assert.deepEqual(f.store.get(f.workspace, chair, 'ballot-cuts', oldSeal.cutId), oldSeal);
  assert.deepEqual(
    f.store.get(f.workspace, chair, 'panels', changed.panelId, hearing.snapshot.panelRevision),
    hearing.snapshot,
  );
});

test('failed pending-work persistence rolls back decision and status, while immutable evidence and the sealed votes survive', (t) => {
  const f = setup(t),
    v = f.open();
  const votes = [v.vote(f.officials[0], 'YES'), v.vote(f.officials[1], 'YES')],
    seal = v.close(2);
  f.db.exec(
    "CREATE TRIGGER test_outbox_failure BEFORE INSERT ON procedure_records WHEN new.kind='decision-outbox' BEGIN SELECT RAISE(ABORT,'test storage failure'); END;",
  );
  assert.throws(() => v.issue(seal, votes), /test storage failure/);
  assert.deepEqual(f.store.list(f.workspace, f.officials[2], 'decisions', null, 4), []);
  assert.deepEqual(f.store.list(f.workspace, f.officials[2], 'decision-status', null, 4), []);
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).decisionHeadId, null);
  f.db.exec('DROP TRIGGER test_outbox_failure');
  assert.equal(v.issue(seal, votes).authority.ballotCutDigest, seal.cutDigest);
  assert.throws(() => f.db.exec('DELETE FROM procedure_commands'), /Immutable/);
});

test('a case grant gives no appointment, distinct member, ballot replacement or casting mandate of its own', (t) => {
  const f = setup(t, { ballotReplacement: 'FORBIDDEN', tiePolicy: 'NO_DECISION' }),
    v = f.open();
  const ghost = { ...f.officials[0], personId: id() };
  assert.throws(() => v.vote(ghost, 'YES'), { code: 'MANDATE_REQUIRED' });
  assert.throws(() => v.vote(f.officials[2], 'YES'), { code: 'NOT_PRESENT_ELIGIBLE' });
  const first = v.vote(f.officials[0], 'YES'),
    second = v.vote(f.officials[1], 'NO');
  assert.throws(() => v.vote(f.officials[0], 'NO', first), { code: 'BALLOT_REPLACEMENT_DENIED' });
  const seal = v.close(2);
  assert.throws(() => v.casting(seal), { code: 'CASTING_VOTE_DENIED' });
  assert.throws(() => v.issue(seal, [first, second]), { code: 'DECISION_NOT_APPROVED' });
});

function adviceFixture(t) {
  const f = setup(t, { requiredConsultationRoles: ['TECHNICAL_DELEGATE'] }),
    v = f.open();
  const adviser = { ...f.officials[0], principalId: id(), personId: id() };
  const appointment = {
    ...f.appointments[0],
    appointmentId: id(),
    personId: adviser.personId,
    role: 'TECHNICAL_DELEGATE',
    eligibleFunctions: ['RecordConsultation'],
  };
  f.register(appointment);
  const payload = {
    ...sample('RecordConsultation'),
    caseId: f.caseId,
    consultedAppointmentId: appointment.appointmentId,
    appointmentGeneration: appointment.generation,
    proposalId: v.p.proposalId,
    proposalDigest: v.p.proposalDigest,
    evidenceCutDigest: v.cut.cutDigest,
  };
  return { f, v, adviser, payload };
}
test('required advice comes from its appointee, remains separate from votes and must be referenced in the decision', (t) => {
  const { f, v, adviser, payload } = adviceFixture(t);
  assert.throws(() => f.apply('RecordConsultation', payload, f.officials[0]), { code: 'MANDATE_REQUIRED' });
  assert.throws(() => f.apply('RecordConsultation', { ...payload, appointmentGeneration: '42' }, adviser), {
    code: 'CONSULTATION_MANDATE_REQUIRED',
  });
  const consultation = f.get(f.apply('RecordConsultation', payload, adviser), adviser);
  assert.equal(consultation.consultedPersonId, adviser.personId);
  assert.throws(() => v.vote(adviser, 'YES'), { code: 'MANDATE_REQUIRED' });
  const votes = [v.vote(f.officials[0], 'YES'), v.vote(f.officials[1], 'YES')],
    cut = v.close(2);
  assert.throws(() => v.issue(cut, votes), { code: 'AUTHORITY_CUT_INVALID' });
  const decision = v.issue(cut, votes, null, [consultation.consultationId]);
  assert.equal(decision.decidedByPersonIds.includes(adviser.personId), false);
  assert.deepEqual(decision.authority.consultationIds, [consultation.consultationId]);
});

test('an additional consultation after ordinary voting is preserved for the next evidence cut and prevents use of the earlier proposal', (t) => {
  const { f, v, adviser, payload } = adviceFixture(t);
  const first = f.get(f.apply('RecordConsultation', payload, adviser), adviser);
  v.vote(f.officials[0], 'YES');
  assert.equal(f.apply('RecordConsultation', payload, adviser).id, first.consultationId);
  const second = f.get(
    f.apply('RecordConsultation', { ...payload, response: 'Documented additional advice' }, adviser),
    adviser,
  );
  assert.throws(() => v.vote(f.officials[1], 'YES'), { code: 'DELIBERATION_STALE' });
  const revised = f.freeze();
  assert.equal(revised.caseRevision, '3');
  assert.deepEqual(revised.consultationIds, [first.consultationId, second.consultationId].sort());
});

function individualReview(t, overrides) {
  const f = setup(t, { method: 'INDIVIDUAL', minimumDistinctMembers: 1, quorumRequired: 1, ...overrides });
  f.route();
  const cut = f.freeze();
  const p = f.proposal(cut);
  const authority = {
    policyId: f.policy.policyId,
    policyRevision: f.policy.policyRevision,
    appointmentIds: [f.appointments[0].appointmentId],
    individualAppointmentGeneration: f.appointments[0].generation,
    panelSnapshotId: null,
    ballotIds: [],
    castingVoteId: null,
    externalVerificationId: null,
    consultationIds: [],
  };
  const issue = (auth = {}, actor = f.officials[0], proposal = p) =>
    f.apply(
      'IssueDecision',
      {
        proposalId: proposal.proposalId,
        proposalDigest: proposal.proposalDigest,
        expectedCaseRevision: proposal.expectedCaseRevision,
        expectedDecisionHeadId: null,
        authority: { ...authority, ...auth },
      },
      actor,
    );
  return { f, cut, p, issue };
}

test('an incomplete proposal recorded by an earlier version stays readable and cannot be issued', (t) => {
  const { f, p, issue } = individualReview(t);
  const { proposalDigest: _proposalDigest, ...facts } = { ...p, proposalId: id(), reasoning: '　' };
  const legacy = { ...facts, proposalDigest: digest(facts) };
  insertStoredRecord(f, 'decision-proposals', legacy.proposalId, legacy);
  const read = (kind) => f.store.get(f.workspace, f.officials[0], kind, legacy.proposalId);
  assert.deepEqual(read('decision-proposals'), legacy);
  assert.equal(read('individual-reviews').state, 'CASE_STALE');
  assert.throws(() => issue({}, f.officials[0], legacy), { code: 'DECISION_BASIS_REQUIRED' });
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).decisionHeadId, null);
  assert.ok(issue().id);
  assert.deepEqual(read('decision-proposals'), legacy);
});

test('opening an individual review binds the evidence and returns the proposal without a panel ballot', (t) => {
  const { f, cut, p } = individualReview(t);
  const request = {
    caseId: f.caseId,
    panelId: null,
    authorityPolicyId: f.policy.policyId,
    evidenceCutDigest: cut.cutDigest,
    proposalId: p.proposalId,
  };
  for (const changes of [{ panelId: id() }, { authorityPolicyId: id() }, { evidenceCutDigest: p.proposalDigest }]) {
    assert.throws(() => f.apply('OpenDeliberation', { ...request, ...changes }), {
      code: 'INDIVIDUAL_MANDATE_REQUIRED',
    });
  }
  const ref = f.apply('OpenDeliberation', request);
  assert.equal(ref.kind, 'decision-proposals');
  assert.equal(ref.id, p.proposalId);
  assert.equal(f.db.prepare("SELECT COUNT(*) AS n FROM procedure_records WHERE kind='deliberations'").get().n, 0);
});

test('individual issuance binds the authenticated person and current generation without any panel or proxy votes', (t) => {
  const { f, cut, p, issue } = individualReview(t);
  const reviewRef = { kind: 'individual-reviews', id: p.proposalId, schemaId: 'IndividualReview' };
  const review = f.get(reviewRef);
  assert.equal(review.state, 'READY');
  assert.equal(review.personId, f.officials[0].personId);
  assert.deepEqual(
    review.appointments.map((a) => a.appointmentId),
    [f.appointments[0].appointmentId],
  );
  assert.deepEqual(f.store.list(f.workspace, f.officials[0], 'individual-reviews', null, 8), [p.proposalId]);
  assert.deepEqual(f.store.list(f.workspace, { ...f.officials[0], caseIds: [] }, 'individual-reviews', null, 8), []);
  assert.throws(() => f.panel(cut), { code: 'JURISDICTION_MISMATCH' });
  assert.throws(() => issue({}, f.officials[1]), { code: 'INDIVIDUAL_MANDATE_REQUIRED' });
  for (const field of ['panelSnapshotId', 'castingVoteId', 'externalVerificationId', 'ballotCutId']) {
    assert.throws(() => issue({ [field]: id() }), { code: 'AUTHORITY_CUT_INVALID' });
  }
  assert.throws(() => issue({ ballotIds: [id()] }), { code: 'AUTHORITY_CUT_INVALID' });
  assert.throws(() => issue({ appointmentIds: f.appointments.map((a) => a.appointmentId) }), {
    code: 'INDIVIDUAL_MANDATE_REQUIRED',
  });
  f.register({ ...f.appointments[0], generation: '2' });
  assert.throws(() => issue(), { code: 'INDIVIDUAL_MANDATE_REQUIRED' });
  const decision = f.get(issue({ individualAppointmentGeneration: '2' }));
  assert.deepEqual(decision.decidedByPersonIds, [f.officials[0].personId]);
  assert.deepEqual(decision.authority.ballotIds, []);
  assert.equal(
    f.db.prepare("SELECT COUNT(*) AS n FROM procedure_records WHERE kind IN ('panels','ballots','ballot-cuts')").get()
      .n,
    0,
  );
});

test('a casting vote mandate cannot authorize reading an individual decision without a ballot cut', (t) => {
  const { f, issue } = individualReview(t);
  const decision = issue();
  f.register({ ...f.appointments[1], generation: '2', eligibleFunctions: ['RecordCastingVote'] });
  assert.throws(() => f.get(decision, f.officials[1]), { code: 'MANDATE_REQUIRED', status: 403 });
});

test('an individual decision includes all required advice, and a received submission makes the reviewed proposal stale', (t) => {
  const { f, cut, p, issue } = individualReview(t, { requiredConsultationRoles: ['TECHNICAL_DELEGATE'] });
  const review = () => f.store.get(f.workspace, f.officials[0], 'individual-reviews', p.proposalId);
  assert.deepEqual(review().missingConsultationRoles, ['TECHNICAL_DELEGATE']);
  assert.equal(review().state, 'CONSULTATION_REQUIRED');
  assert.throws(() => issue(), { code: 'CONSULTATION_MISSING' });
  const adviser = f.officials[1];
  const appointment = {
    ...f.appointments[1],
    generation: '2',
    role: 'TECHNICAL_DELEGATE',
    eligibleFunctions: ['RecordConsultation'],
  };
  f.register(appointment);
  const consultation = f.apply(
    'RecordConsultation',
    {
      ...sample('RecordConsultation'),
      caseId: f.caseId,
      consultedAppointmentId: appointment.appointmentId,
      appointmentGeneration: appointment.generation,
      proposalId: p.proposalId,
      proposalDigest: p.proposalDigest,
      evidenceCutDigest: cut.cutDigest,
    },
    adviser,
  );
  assert.deepEqual(review().consultationIds, [consultation.id]);
  assert.equal(review().state, 'READY');
  assert.throws(() => issue(), { code: 'AUTHORITY_CUT_INVALID' });
  const newEvidence = {
    commandId: id(),
    operation: 'RecordPartySubmission',
    payload: { ...sample('RecordPartySubmission'), caseId: f.caseId, expectedCaseRevision: p.expectedCaseRevision },
  };
  f.entries.append(f.workspace, f.clerk, newEvidence, Buffer.from(JSON.stringify(newEvidence)));
  assert.equal(review().state, 'CASE_STALE');
  assert.throws(() => issue({ consultationIds: [consultation.id] }), { code: 'PROPOSAL_STALE' });
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).decisionHeadId, null);
});

test('an unresolved personal conflict and an ended individual appointment prevent issuance', (t) => {
  const { f, issue } = individualReview(t);
  f.apply('RecordConflictDeclaration', {
    caseId: f.caseId,
    appointmentId: f.appointments[0].appointmentId,
    relationship: 'Disclosed affiliation',
    evidenceRefs: [],
  });
  assert.throws(() => issue(), { code: 'CONFLICT_REVIEW_REQUIRED' });
  f.register({
    ...f.appointments[0],
    generation: '2',
    endedAt: '2026-11-30T00:00:00.000Z',
    endReason: 'End of assignment',
  });
  assert.throws(() => issue({ individualAppointmentGeneration: '2' }), { code: 'MANDATE_REQUIRED' });
});

test('an acting official issues a pending referral under their own appointment', (t) => {
  const { f, cut, p, issue } = individualReview(t);
  const original = f.appointments[0];
  f.register({ ...original, generation: '2', endedAt: '2026-11-30T00:00:00.000Z', endReason: 'Unavailable' });
  const acting = { ...f.officials[0], personId: id(), principalId: id() };
  const appointment = { ...original, appointmentId: id(), personId: acting.personId };
  const authority = {
    appointmentIds: [appointment.appointmentId],
    individualAppointmentGeneration: appointment.generation,
  };
  assert.throws(() => issue(authority, acting), { code: 'MANDATE_REQUIRED' });
  const delegate = { ...appointment, appointmentId: id(), role: 'TECHNICAL_DELEGATE' };
  f.register(delegate);
  assert.throws(() => issue({ ...authority, appointmentIds: [delegate.appointmentId] }, acting), {
    code: 'MANDATE_REQUIRED',
  });
  f.register(appointment);
  assert.throws(() => issue({}, acting), { code: 'INDIVIDUAL_MANDATE_REQUIRED' });
  const issued = issue(authority, acting);
  const decision = f.store.get(f.workspace, acting, issued.kind, issued.id);
  assert.deepEqual(decision.decidedByPersonIds, [acting.personId]);
  assert.deepEqual(decision.authority.appointmentIds, [appointment.appointmentId]);
  assert.equal(decision.proposal.proposalDigest, p.proposalDigest);
  assert.equal(decision.proposal.evidenceCutDigest, cut.cutDigest);
});

test('a corrected translation keeps both versions and requires an available original before freezing the case', (t) => {
  const f = setup(t);
  f.route();
  const bytes = Buffer.from('The oral response was: the request is deferred.');
  const originalDigest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const sampleEntry = sample('RecordPartySubmission');
  const file = (text, revision, original = originalDigest) => {
    const cmd = {
      commandId: id(),
      operation: 'RecordPartySubmission',
      payload: {
        ...sampleEntry,
        caseId: f.caseId,
        expectedCaseRevision: f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision,
        text,
        translation: {
          ...sampleEntry.translation,
          originalDigest: original,
          translationRevision: revision,
          confirmation: 'CONFIRMED',
        },
      },
    };
    return f.entries.append(f.workspace, f.clerk, cmd, Buffer.from(JSON.stringify(cmd))).id;
  };
  const freeze = (...partySubmissionIds) =>
    f.get(
      f.apply('FreezeCaseRecord', {
        caseId: f.caseId,
        scope: f.scope,
        expectedCaseRevision: f.entries.getCase(f.workspace, f.clerk, f.caseId).caseRevision,
        evidenceIds: [],
        partySubmissionIds,
      }),
    );
  const first = file('The request is declined.', '1');
  assert.throws(() => freeze(first), { code: 'TRANSLATION_ORIGINAL_UNAVAILABLE' });
  const upload = (owner, scope) => {
    const source = {
      uploadId: id(),
      scope,
      expectedDigest: originalDigest,
      expectedSize: String(bytes.length),
      mediaType: 'text/plain',
    };
    f.blobs.begin(f.workspace, owner, source, new Date(Date.now() + 60000).toISOString());
    f.blobs.put(f.workspace, owner, source.uploadId, 0, bytes.length, bytes);
    f.blobs.complete(f.workspace, owner, source);
  };
  upload(id(), f.scope);
  upload(f.clerk.principalId, { ...f.scope, coverage: 'EVENTS', eventIds: [id()] });
  assert.throws(() => freeze(first), { code: 'TRANSLATION_ORIGINAL_UNAVAILABLE' });
  upload(f.clerk.principalId, f.scope);
  const prior = freeze(first);
  const correction = file('The request is deferred.', '2');
  assert.equal(
    f.store.caseDesk(f.workspace, f.officials[0], f.caseId).deskActions.latestTranslationCorrectionId,
    correction,
  );
  assert.throws(() => freeze(first), { code: 'EVIDENCE_LIST_INCOMPLETE' });
  const current = freeze(first, correction);
  assert.notEqual(current.cutDigest, prior.cutDigest);
  assert.deepEqual(prior.partySubmissionIds, [first]);
  assert.deepEqual(current.partySubmissionIds, [first, correction].sort());
  for (const [entryId, text, revision] of [
    [first, 'The request is declined.', '1'],
    [correction, 'The request is deferred.', '2'],
  ]) {
    const item = f.entries.get(f.workspace, f.clerk, entryId);
    const record = JSON.parse(Buffer.concat(f.entries.content(f.workspace, f.clerk, item.recordDigest).chunks));
    assert.equal(item.state, 'RECEIVED_PENDING_REVIEW');
    assert.equal(record.text, text);
    assert.equal(record.translation.translationRevision, revision);
    assert.equal(record.translation.originalDigest, originalDigest);
  }
  assert.equal(f.entries.getCase(f.workspace, f.clerk, f.caseId).decisionHeadId, null);

  const { translation: _translation, ...statementFields } = sampleEntry;
  const statement = {
    commandId: id(),
    operation: 'RecordPartySubmission',
    payload: {
      ...statementFields,
      caseId: f.caseId,
      expectedCaseRevision: current.caseRevision,
      submissionKind: 'STATEMENT',
      text: 'Original witness statement.',
    },
  };
  const originalEntry = f.entries.append(f.workspace, f.clerk, statement, Buffer.from(JSON.stringify(statement)));
  const nativeDigest = f.entries.get(f.workspace, f.clerk, originalEntry.id).recordDigest;
  const nativeTranslation = file('Translation of the filed witness statement.', '1', nativeDigest);
  const final = freeze(first, correction, originalEntry.id, nativeTranslation);
  assert.deepEqual(final.partySubmissionIds, [first, correction, originalEntry.id, nativeTranslation].sort());
});

test('routes an office case across large SQLite revision numbers and leaves the ledger intact at exhaustion', (t) => {
  const f = setup(t);
  const first = f.route();
  const max = 9223372036854775807n;
  const seedRoute = f.db
    .prepare(`INSERT INTO procedure_records(workspace,case_id,kind,id,version,actor,entered_at,record)
    SELECT workspace,case_id,kind,id,?,actor,entered_at,record FROM procedure_records
    WHERE workspace=? AND kind='routing' AND id=? AND version=1`);
  const versions = () =>
    f.db
      .prepare(
        "SELECT CAST(version AS TEXT) AS n FROM procedure_records WHERE workspace=? AND kind='routing' AND id=? ORDER BY version DESC",
      )
      .all(f.workspace, f.caseId)
      .map((row) => row.n);
  const seedCase = (revision, previous) =>
    f.db
      .prepare('INSERT INTO procedure_case_changes VALUES(?,?,?,?)')
      .run(f.workspace, f.caseId, revision, JSON.stringify({ ...previous, caseRevision: String(revision) }));
  const route = (expectedCaseRevision) =>
    f.apply('RouteCase', {
      caseId: f.caseId,
      expectedCaseRevision,
      policyId: f.policy.policyId,
      bodyId: null,
      routeReason: 'Recorded office referral',
      admissibility: 'ADMISSIBLE',
    });
  const exact = 9007199254740993n;
  seedRoute.run(exact, f.workspace, f.caseId);
  seedCase(exact, first);
  assert.equal(f.get(route(String(exact))).caseRevision, String(exact + 1n));
  assert.deepEqual(versions().slice(0, 2), [String(exact + 1n), String(exact)]);
  seedRoute.run(max - 1n, f.workspace, f.caseId);
  assert.equal(f.get(route(String(exact + 1n))).caseRevision, String(exact + 2n));
  assert.equal(versions()[0], String(max));
  const before = f.entries.getCase(f.workspace, f.clerk, f.caseId);
  const count = () => f.db.prepare('SELECT COUNT(*) AS n FROM procedure_commands').get().n;
  const commands = count();
  assert.throws(() => route(before.caseRevision), { code: 'REVISION_EXHAUSTED' });
  assert.deepEqual(f.entries.getCase(f.workspace, f.clerk, f.caseId), before);
  assert.equal(count(), commands);
  assert.equal(versions()[0], String(max));
});

test('public extracts require the disclosure clause and both ordinary voters approve the exact public wording', (t) => {
  const publicExtract = {
    reference: 'Ruling 12',
    outcome: 'The request was referred.',
    reasons: 'The designated office must review this request.',
    reviewInstructions: 'Contact the registry for the adopted review procedure.',
  };
  const edit = (p) => {
    p.publicExtract = publicExtract;
  };
  const privateCase = setup(t);
  privateCase.route();
  const privateCut = privateCase.freeze();
  assert.throws(() => privateCase.proposal(privateCut, edit), { code: 'PUBLIC_EXTRACT_NOT_AUTHORIZED' });

  const rule = sample('RegisterAuthorityPolicy').policy.ruleRefs[0];
  const f = setup(t, { publicExtractRule: rule });
  const meeting = f.open(edit);
  const votes = [meeting.vote(f.officials[0], 'YES'), meeting.vote(f.officials[1], 'YES')];
  const ruling = meeting.issue(meeting.close(2), votes);
  assert.deepEqual(ruling.proposal.publicExtract, publicExtract);
  const { proposalDigest, ...body } = ruling.proposal;
  assert.equal(digest(body), proposalDigest);
  assert.notEqual(
    digest({ ...body, publicExtract: { ...publicExtract, outcome: 'A different ruling' } }),
    proposalDigest,
  );
});

test('an adopted reporting-party hearing condition holds a draft until the frozen record contains the party’s opportunity', (t) => {
  const ruleRef = { ...sample('RegisterAuthorityPolicy').policy.ruleRefs[0], verification: 'EVENT_ADOPTED' };
  const reporter = id(),
    representative = id();
  const f = setup(
    t,
    {
      ruleRefs: [
        ruleRef,
        { ...ruleRef, clause: 'Other adopted clause' },
        { ...ruleRef, verification: 'TEXT_VERIFIED' },
      ],
      partyHearingRule: {
        ruleRef,
        parties: ['REPORTER', 'REPRESENTATIVE'],
        modes: ['WRITTEN'],
        allowExpressDecline: false,
      },
    },
    {
      receipt: {
        reportedByRef: reporter,
        representation: { representativeRef: representative, relationship: 'Authorized representative' },
      },
    },
  );
  f.route();
  const empty = f.freeze();
  assert.throws(() => f.proposal(empty), { code: 'PARTY_HEARING_RECORD_REQUIRED' });

  const bytes = Buffer.from('Signed office minutes with the notice, opportunity, access decision and responses');
  const doc = {
    uploadId: id(),
    expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
    expectedSize: String(bytes.length),
    mediaType: 'text/plain',
    scope: f.scope,
  };
  f.blobs.begin(f.workspace, f.clerk.principalId, doc, new Date(Date.now() + 60000).toISOString());
  f.blobs.put(f.workspace, f.clerk.principalId, doc.uploadId, 0, bytes.length, bytes);
  f.blobs.complete(f.workspace, f.clerk.principalId, doc);
  const ids = [];
  const minute = {
    heldAt: new Date(fixtureTime - 3600000).toISOString(),
    mode: 'WRITTEN',
    disposition: 'RESPONDED',
    ruleRef,
    informationDisclosed: 'The substantive findings and a redacted account.',
    opportunityGiven: 'The party read the account and supplied written observations.',
    accessRefusals: [
      {
        material: 'Other parties’ private contact details',
        reason: 'The procedure protects contact details',
        authorizedByPersonId: f.officials[0].personId,
        ruleRef,
      },
    ],
  };
  function file(partyId, hearing, evidenceRefs = [{ kind: 'DOCUMENT', digest: doc.expectedDigest }]) {
    const current = f.entries.getCase(f.workspace, f.clerk, f.caseId);
    const command = validateRecord('RecordPartySubmissionCommand', {
      schemaVersion: '3.0',
      expiresAt: new Date(fixtureTime + 60000).toISOString(),
      workspaceId: f.workspace,
      targetId: f.caseId,
      commandId: id(),
      operation: 'RecordPartySubmission',
      payload: {
        received: sample('RecordPartySubmission').received,
        caseId: f.caseId,
        partyId,
        submissionKind: 'RESPONSE',
        expectedCaseRevision: current.caseRevision,
        text: 'Minutes entry ' + (ids.length + 1),
        evidenceRefs,
        hearing,
      },
    });
    f.entries.append(f.workspace, f.clerk, command, Buffer.from(JSON.stringify(command)));
    ids.push(command.commandId);
    return f.get(
      f.apply('FreezeCaseRecord', {
        caseId: f.caseId,
        scope: f.scope,
        expectedCaseRevision: String(BigInt(current.caseRevision) + 1n),
        partySubmissionIds: [...ids],
        evidenceIds: [],
      }),
    );
  }
  const insufficient = { code: 'PARTY_HEARING_RECORD_INSUFFICIENT' };
  const first = file(reporter, minute);
  assert.throws(() => f.proposal(first), { code: 'PARTY_HEARING_RECORD_REQUIRED' });
  const missingProof = file(representative, minute, []);
  assert.throws(() => f.proposal(missingProof), insufficient);
  const wrongAuthority = file(representative, {
    ...minute,
    accessRefusals: [{ ...minute.accessRefusals[0], ruleRef: { ...ruleRef, clause: 'Different provision' } }],
  });
  assert.throws(() => f.proposal(wrongAuthority), insufficient);
  const unadoptedAuthority = file(representative, {
    ...minute,
    accessRefusals: [{ ...minute.accessRefusals[0], ruleRef: f.policy.ruleRefs[2] }],
  });
  assert.throws(() => f.proposal(unadoptedAuthority), insufficient);
  const wrongMode = file(representative, { ...minute, mode: 'ORAL' });
  assert.throws(() => f.proposal(wrongMode), insufficient);
  const declined = file(representative, { ...minute, disposition: 'EXPRESSLY_DECLINED' });
  assert.throws(() => f.proposal(declined), insufficient);
  const future = file(representative, { ...minute, heldAt: new Date(fixtureTime + 1).toISOString() });
  assert.throws(() => f.proposal(future), insufficient);
  const complete = file(representative, minute);
  assert.throws(
    () =>
      f.proposal(complete, (p) => {
        p.ruleRefs = [f.policy.ruleRefs[1]];
      }),
    { code: 'PARTY_HEARING_RULE_REQUIRED' },
  );
  const p = f.proposal(complete);
  const vote = f.convene(complete, p, f.panel(complete));
  const ballots = [vote.vote(f.officials[0], 'YES'), vote.vote(f.officials[1], 'YES')];
  assert.equal(vote.issue(vote.close(2), ballots).proposal.evidenceCutDigest, complete.cutDigest);
});
