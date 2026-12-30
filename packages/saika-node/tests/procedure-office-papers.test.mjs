// SPDX-License-Identifier: Apache-2.0
// Office papers on manual outcomes: team roster rulings, ordinary timetable reviews and postponements, the paper
// rules an external decision meets, and the shared application checks on a run change.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import test from 'node:test';

import { canonicalizeWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { authorityPayloadDigest as digest } from '../src/procedure-validation.mjs';
import { hallReleaseOrder } from '../src/records/procedures/office-hall-return.mjs';
import { checkPostponedOfficeWindow } from '../src/records/procedures/postponed-office-window.mjs';
import { problem } from '../src/wire.mjs';

import { example } from './support/procedure-fixtures.mjs';
import { alterRecord, procedureOffice } from './support/procedure-office.mjs';

const later = (ms) => new Date(Date.now() + ms).toISOString();
const documentRef = (digest) => ({ kind: 'DOCUMENT', digest });
/** Waits until the clock has passed `instant`, so a following record is strictly later. */
function after(instant) {
  while (Date.now() <= Date.parse(instant));
}

/** Routes a case under `policy`, freezes it and returns the evidence cut. */
function hear(office, actor, caseId, policy) {
  office.route(actor, caseId, policy.policyId);
  return office.freeze(actor, caseId);
}
/** A proposal whose single manual outcome on the case carries `paper`. */
function paperProposal(office, caseId, cut, policy, paper, changes = {}) {
  return office.proposal(caseId, cut, policy, {
    effects: [office.manualEffect(office.caseTarget(caseId), paper)],
    ...changes,
  });
}
function draftRefusal(office, actor, proposal) {
  return office.refusal(actor, 'DraftDecision', { proposal }, proposal.caseId);
}

const fixedDeadline = (office, fixedAt) => ({
  policyId: randomUUID(),
  trigger: 'FIXED_TIME',
  durationSeconds: null,
  fixedAt,
  boundary: 'EXCLUSIVE',
  ruleRefs: [office.doc],
  lateReceiptHandling: 'RECORD_THEN_ADMISSIBILITY_REVIEW',
});

/** Roster rulings under a deadline that has not passed (`roster`) and one that has (`late`). */
function rosterOffice(t) {
  const office = procedureOffice(t);
  const judge = office.appoint();
  const ruleRef = office.clause('Team roster amendments');
  const timely = fixedDeadline(office, later(3600000)),
    passed = fixedDeadline(office, later(-3600000));
  const rosterPolicy = (deadline) =>
    office.policy({
      decisionKind: 'ELIGIBILITY',
      ruleRefs: [office.doc, ruleRef],
      officeRosterRule: {
        ruleRef,
        deadlinePolicyId: deadline.policyId,
        filingClock: 'CENTRAL_RECEIPT_ENTRY',
        amendments: 'PROSPECTIVE_ONLY',
      },
    });
  const roster = rosterPolicy(timely),
    late = rosterPolicy(passed);
  office.adopt([roster, late], { deadlinePolicies: [timely, passed] });
  return { office, judge, ruleRef, roster, late };
}

/** Uploads a Director team roster amendment request and files it as an ELIGIBILITY case. */
function fileRosterRequest(office, { eventId = randomUUID(), teamId = 'Team East' } = {}) {
  const requestId = randomUUID();
  const basis = {
    eventId,
    teamId,
    revision: 1,
    source: 'FIRST_TEAM_RESULT',
    filed: [{ participantId: 'P-1', playerName: 'First Shooter' }],
    proposed: [{ participantId: 'P-2', playerName: 'Second Shooter' }],
    resultSources: [],
  };
  const expectedDigest = createHash('sha256').update(JSON.stringify(basis)).digest('hex');
  const paper = {
    format: 'saika-team-roster-request',
    version: 1,
    receipt: { request: { id: requestId, eventId, teamId, expectedDigest }, basis },
  };
  const documentDigest = office.upload(Buffer.from(JSON.stringify(paper)));
  const caseId = office.file({
    caseKind: 'ELIGIBILITY',
    sourceReceiptNumber: requestId,
    evidenceRefs: [...office.refs, documentRef(documentDigest)],
  });
  const change = {
    requestId,
    documentDigest,
    eventId,
    teamId,
    baseRevision: '1',
    resultingRevision: '2',
    disposition: 'APPROVE_PROSPECTIVE_CHANGE',
  };
  return { caseId, change };
}

test('a roster ruling approves one filed team amendment and records it after the parties are served', (t) => {
  const { office, judge, ruleRef, roster } = rosterOffice(t);
  const first = fileRosterRequest(office);
  const rival = fileRosterRequest(office, { eventId: first.change.eventId, teamId: first.change.teamId });
  const actor = office.official(judge, [first.caseId, rival.caseId], { manualOutcomeOwner: office.owner });
  const cut = hear(office, actor, first.caseId, roster);
  const ruling = (change, changes = { ruleRefs: [ruleRef] }) =>
    paperProposal(office, first.caseId, cut, roster, { officeRosterChange: change }, changes);

  // Under a roster rule, a manual outcome needs the filed amendment under the rule's clause.
  assert.deepEqual(draftRefusal(office, actor, office.proposal(first.caseId, cut, roster, { ruleRefs: [ruleRef] })), {
    status: 409,
    code: 'ROSTER_RULING_SOURCE_REQUIRED',
  });
  assert.deepEqual(draftRefusal(office, actor, ruling(first.change, {})), {
    status: 409,
    code: 'ROSTER_RULING_SOURCE_REQUIRED',
  });
  for (const change of [
    { ...first.change, requestId: randomUUID() },
    { ...first.change, resultingRevision: '1' },
    { ...first.change, teamId: 'Team West' },
  ])
    assert.deepEqual(draftRefusal(office, actor, ruling(change)), {
      status: 409,
      code: 'ROSTER_RULING_SOURCE_MISMATCH',
    });
  // The roster check runs before the timetable and copy delivery checks and refuses each of their papers in its first
  // condition, with its own code, although the same ruling without it is drafted. A hall return is not excluded: it
  // passes the roster check and the hall check after it refuses it under this policy.
  const withPaper = (paper) =>
    paperProposal(
      office,
      first.caseId,
      cut,
      roster,
      { officeRosterChange: first.change, ...paper },
      { ruleRefs: [ruleRef] },
    );
  const { officeTimetableReview, officePostponement, officeCopyDelivery, officeHallReturn } = office.unfiledPapers();
  for (const [key, value] of Object.entries({ officeTimetableReview, officePostponement, officeCopyDelivery }))
    assert.deepEqual(
      draftRefusal(office, actor, withPaper({ [key]: value })),
      { status: 409, code: 'ROSTER_RULING_SOURCE_REQUIRED' },
      key,
    );
  assert.deepEqual(draftRefusal(office, actor, withPaper({ officeHallReturn })), {
    status: 409,
    code: 'OFFICE_HALL_RETURN_RULE_REQUIRED',
  });
  office.draft(actor, withPaper({}));
  // An official with a separate account reads the request filed with the case and cites evidence of their own.
  const elsewhereAccount = randomUUID();
  const elsewhere = office.as(
    'procedure-official',
    { personId: judge.personId, caseIds: [first.caseId], manualOutcomeOwner: office.owner },
    elsewhereAccount,
  );
  const ownProof = [documentRef(office.upload(undefined, elsewhereAccount))];
  office.draft(
    elsewhere,
    paperProposal(
      office,
      first.caseId,
      cut,
      roster,
      { officeRosterChange: first.change, evidenceRefs: ownProof },
      {
        ruleRefs: [ruleRef],
      },
    ),
  );

  const { decision } = office.decide(actor, judge, first.caseId, roster, {
    ruleRefs: [ruleRef],
    effects: (target) => [office.manualEffect(target, { officeRosterChange: first.change })],
  });
  // A second approval of the same team revision can be drafted but not issued.
  const rivalCut = hear(office, actor, rival.caseId, roster);
  const rivalRuling = (rivalProposal) =>
    paperProposal(office, rival.caseId, rivalCut, roster, { officeRosterChange: rival.change }, rivalProposal);
  const competing = office.draft(actor, rivalRuling({ ruleRefs: [ruleRef] }));
  assert.deepEqual(
    office.refusal(actor, 'IssueDecision', office.issuePayload(competing, roster, judge), rival.caseId),
    { status: 409, code: 'ROSTER_APPROVAL_ALREADY_ISSUED' },
  );

  // The amendment is recorded only after the parties are served.
  const [effect] = decision.proposal.effects;
  const unserved = { receipt: office.manualReceipt(actor, decision, effect) };
  assert.deepEqual(office.refusal(actor, 'RecordDecisionApplication', unserved, first.caseId), {
    status: 409,
    code: 'ROSTER_RULING_NOTICE_REQUIRED',
  });
  assert.equal(office.store.rosterRuling(office.clerk, first.caseId), null);
  const issued = decision.issuedAt.recordedAt;
  after(issued);
  office.serve(actor, judge, decision, issued.replace('Z', '1Z'));
  unserved.receipt.manualReconciliation.observedAt = issued;
  assert.deepEqual(office.refusal(actor, 'RecordDecisionApplication', unserved, first.caseId), {
    status: 409,
    code: 'ROSTER_RULING_NOTICE_REQUIRED',
  });
  const applied = office.applyManual(actor, decision, effect);
  assert.equal(office.store.rosterRuling(office.clerk, first.caseId), null);
  // Confirmation records the disposition from the filed request, also for an official with another account.
  office.confirm(elsewhere, decision, [applied.id]);
  const served = office.store.rosterRuling(office.clerk, first.caseId);
  assert.equal(served.state, 'CURRENT');
  assert.equal(served.decisionId, decision.decisionId);
  assert.equal(served.caseId, first.caseId);
  assert.equal(served.resultingRevision, '2');

  // The register now continues from the approved roster; a request on the first filing no longer fits.
  assert.deepEqual(draftRefusal(office, actor, rivalRuling({ ruleRefs: [ruleRef] })), {
    status: 409,
    code: 'ROSTER_REGISTER_REVISION_CHANGED',
  });

  assert.equal(office.desk(actor, first.caseId).deskActions.canCloseResolved, true);
  office.submit(actor, 'CloseProcedureCase', office.closePayload(actor, first.caseId), first.caseId);
  assert.equal(office.caseOf(first.caseId).lifecycle, 'CLOSED');
});

test('a late roster request can be denied, but its approval needs a deadline review', (t) => {
  const { office, judge, ruleRef, late } = rosterOffice(t);
  const filed = fileRosterRequest(office);
  const actor = office.official(judge, [filed.caseId]);
  const cut = hear(office, actor, filed.caseId, late);
  const ruling = (change) =>
    paperProposal(office, filed.caseId, cut, late, { officeRosterChange: change }, { ruleRefs: [ruleRef] });
  assert.deepEqual(draftRefusal(office, actor, ruling(filed.change)), {
    status: 409,
    code: 'ROSTER_RULING_DEADLINE_REVIEW_REQUIRED',
  });
  const denial = ruling({ ...filed.change, disposition: 'DENY_CHANGE', resultingRevision: '1' });
  office.draft(actor, denial);
  assert.equal(office.read(actor, 'decision-proposals', denial.proposalId).proposalDigest, denial.proposalDigest);
});

/**
 * Schedule variation cases: an organizer files schedule proposals, a recorder records the technical meeting
 * named by the timetable rule, and an adviser gives the advice the postponement policy requires.
 */
function scheduleOffice(t, organizerTerms = {}) {
  const run = {
    runId: randomUUID(),
    cellId: randomUUID(),
    planId: randomUUID(),
    currentStepId: randomUUID(),
    state: 'PLANNED',
    lifecycleEpoch: '0',
    controlRevision: '0',
    blockingConditionIds: [],
  };
  // One planned run of the adopted edition, imported from the configuration when the Node opens.
  const office = procedureOffice(t, {
    config: ({ scope, manifestId }) => ({ scheduledRuns: [{ scope, run: { ...run, ruleManifestId: manifestId } }] }),
  });
  const judge = office.appoint();
  const organizerAppointment = office.appoint({
    role: 'ORGANIZER',
    eligibleFunctions: ['ProposeScheduleChange', 'ChangeRunLifecycle'],
    ...organizerTerms,
  });
  const recorderAppointment = office.appoint({
    role: 'TECHNICAL_DELEGATE',
    eligibleFunctions: ['RecordTechnicalMeeting'],
  });
  const adviser = office.appoint({ role: 'TECHNICAL_DELEGATE', eligibleFunctions: ['RecordConsultation'] });
  const appointed = (permission, appointment) =>
    office.as(permission, {
      personId: appointment.personId,
      appointmentId: appointment.appointmentId,
      appointmentGeneration: appointment.generation,
    });
  const meetingId = randomUUID();
  const timetableRule = {
    meetingId,
    ruleRef: office.clause('Ordinary timetable changes'),
    ordinaryChanges: 'REVIEW_EARLY_RETURN_LATE',
  };
  const postponementRule = office.clause('Postponement of a run');
  const timetable = office.policy({
    decisionKind: 'SCHEDULE_VARIATION',
    ruleRefs: [office.doc, timetableRule.ruleRef],
    officeTimetableRule: timetableRule,
  });
  const postponement = office.policy({
    decisionKind: 'SCHEDULE_VARIATION',
    ruleRefs: [office.doc, postponementRule],
    officePostponementRule: postponementRule,
    requiredConsultationRoles: ['TECHNICAL_DELEGATE'],
    permittedEffectKinds: ['MANUAL_OUTCOME_ONLY', 'CHANGE_LIFECYCLE'],
  });
  const plain = office.policy({
    decisionKind: 'SCHEDULE_VARIATION',
    permittedEffectKinds: ['MANUAL_OUTCOME_ONLY', 'CHANGE_LIFECYCLE'],
  });
  // The venue custodian signs hall bookings and releases; one policy also holds the hall return rule.
  const custodian = generateKeyPairSync('ed25519');
  const hallRule = {
    ruleRef: office.clause('Return of office halls'),
    custodianKeyDigest: 'sha256:' + createHash('sha256').update(custodianKey(custodian)).digest('hex'),
  };
  const halls = office.policy({
    decisionKind: 'SCHEDULE_VARIATION',
    ruleRefs: [office.doc, timetableRule.ruleRef, hallRule.ruleRef],
    officeTimetableRule: timetableRule,
    officeHallReturnRule: hallRule,
  });
  office.adopt([timetable, postponement, plain, halls]);
  return {
    office,
    run: { ...run, ruleManifestId: office.manifest.manifestId },
    judge,
    adviser,
    organizer: appointed('schedule-organizer', organizerAppointment),
    recorder: appointed('meeting-recorder', recorderAppointment),
    reporter: organizerAppointment.personId,
    meetingId,
    timetableRule,
    postponementRule,
    timetable,
    postponement,
    plain,
    custodian,
    hallRule,
    halls,
  };
}

const custodianKey = (custodian) => custodian.publicKey.export({ type: 'spki', format: 'der' });
/** Uploads a value signed by the venue custodian and returns its digest. */
function signedOriginal(office, custodian, value) {
  const signature = sign(null, canonicalizeWireJson(Buffer.from(JSON.stringify(value))), custodian.privateKey);
  const original = {
    value,
    publicKey: custodianKey(custodian).toString('base64url'),
    signature: signature.toString('base64url'),
  };
  return office.upload(Buffer.from(JSON.stringify(original)));
}

/** Files a schedule proposal and uploads its exact command as the request exhibit. */
function propose(office, organizer, { evidence = [], affectedRecipientRefs } = {}) {
  const changeDigest = office.upload();
  const payload = {
    ...example('ProposeScheduleChange'),
    proposalId: randomUUID(),
    expectedScheduleRevision: '0',
    changeDigest,
    affectedScope: office.scope,
    changeReason: 'Move the document intake to the afternoon.',
    afterTechnicalMeeting: false,
    evidenceRefs: evidence.map(documentRef),
    ...(affectedRecipientRefs && { affectedRecipientRefs }),
  };
  const bytes = Buffer.from(JSON.stringify(office.command('ProposeScheduleChange', payload, payload.proposalId)));
  assert.equal(office.store.submit(organizer, bytes).phase, 'COMMITTED');
  const filing = office.read(organizer, 'schedule-proposals', payload.proposalId);
  return { proposalId: payload.proposalId, changeDigest, exhibit: office.upload(bytes), filing };
}

function recordMeeting(office, recorder, meetingId, minutesDigest, occurredAt) {
  office.submit(
    recorder,
    'RecordTechnicalMeeting',
    {
      meetingId,
      scope: office.scope,
      minutesDigest,
      attendeeAppointmentIds: [],
      heldAt: {
        occurredAt,
        recordedAt: occurredAt,
        uncertaintyMs: '0',
        basis: 'OFFICIAL_ATTESTATION',
        evidenceRefs: [{ kind: 'SIGNED_MINUTES', digest: minutesDigest }],
      },
    },
    meetingId,
  );
}

test('an ordinary timetable review follows the technical meeting and is applied only after service', (t) => {
  const world = scheduleOffice(t);
  const { office, judge, organizer, reporter, timetable } = world;
  const minutes = office.upload();
  // Two requests filed before the meeting (one naming another affected person) and one after it.
  const early = propose(office, organizer);
  const wide = propose(office, organizer, { affectedRecipientRefs: [randomUUID()] });
  after(wide.filing.filing.filedAt);
  const heldAt = new Date().toISOString();
  recordMeeting(office, world.recorder, world.meetingId, minutes, heldAt);
  after(heldAt);
  const late = propose(office, organizer);

  const fileReview = (request) =>
    office.file({
      caseKind: 'SCHEDULE_VARIATION',
      reportedByRef: reporter,
      evidenceRefs: [...office.refs, ...[request.exhibit, request.changeDigest, minutes].map(documentRef)],
    });
  const [earlyCase, wideCase, lateCase, plainCase] = [early, wide, late, early].map(fileReview);
  const actor = office.official(judge, [earlyCase, wideCase, lateCase, plainCase], {
    manualOutcomeOwner: office.owner,
  });
  const ruleRefs = [world.timetableRule.ruleRef];
  const review = (request, changes = {}) => ({
    officeTimetableReview: {
      scheduleProposalId: request.proposalId,
      requestDocumentDigest: request.exhibit,
      minutesDigest: minutes,
      expectedScheduleRevision: '0',
      subject: 'DOCUMENT_INTAKE',
      requestKind: 'ORDINARY',
      disposition: 'APPROVE_PAPER_REVISION',
      affectedRecipientRefs: [reporter],
      ...changes,
    },
  });

  // A policy without the timetable rule cannot decide a timetable review.
  const plainCut = hear(office, actor, plainCase, world.plain);
  assert.deepEqual(
    draftRefusal(office, actor, paperProposal(office, plainCase, plainCut, world.plain, review(early))),
    {
      status: 409,
      code: 'OFFICE_TIMETABLE_RULE_REQUIRED',
    },
  );

  const cut = hear(office, actor, earlyCase, timetable);
  const draft = (paper) => paperProposal(office, earlyCase, cut, timetable, paper, { ruleRefs });
  assert.deepEqual(draftRefusal(office, actor, draft(review(late))), {
    status: 409,
    code: 'OFFICE_TIMETABLE_SOURCE_MISMATCH',
  });
  // An exhibit from this case must match the named filing, its revision and the meeting minutes.
  for (const mismatch of [
    { scheduleProposalId: wide.proposalId },
    { expectedScheduleRevision: '1' },
    { minutesDigest: early.changeDigest },
  ]) {
    assert.deepEqual(draftRefusal(office, actor, draft(review(early, mismatch))), {
      status: 409,
      code: 'OFFICE_TIMETABLE_SOURCE_MISMATCH',
    });
  }
  assert.deepEqual(draftRefusal(office, actor, draft(review(early, { affectedRecipientRefs: [randomUUID()] }))), {
    status: 409,
    code: 'OFFICE_TIMETABLE_RECIPIENTS_REQUIRED',
  });

  // A request filed after the meeting may only be returned for review.
  const lateCut = hear(office, actor, lateCase, timetable);
  const lateDraft = (paper) => paperProposal(office, lateCase, lateCut, timetable, paper, { ruleRefs });
  assert.deepEqual(draftRefusal(office, actor, lateDraft(review(late))), {
    status: 409,
    code: 'ORDINARY_TIMETABLE_CHANGE_AFTER_MEETING',
  });
  office.draft(actor, lateDraft(review(late, { disposition: 'RETURN_FOR_REVIEW' })));

  // A review naming a person outside the notice policy's recipients is drafted but cannot be issued.
  const wideCut = hear(office, actor, wideCase, timetable);
  const incomplete = paperProposal(office, wideCase, wideCut, timetable, review(wide), { ruleRefs });
  assert.deepEqual(draftRefusal(office, actor, incomplete), {
    status: 409,
    code: 'OFFICE_TIMETABLE_RECIPIENTS_REQUIRED',
  });
  const everyone = [reporter, ...wide.filing.filing.affectedRecipientRefs];
  const wideProposal = office.draft(
    actor,
    paperProposal(office, wideCase, wideCut, timetable, review(wide, { affectedRecipientRefs: everyone }), {
      ruleRefs,
    }),
  );
  assert.deepEqual(
    office.refusal(actor, 'IssueDecision', office.issuePayload(wideProposal, timetable, judge), wideCase),
    { status: 409, code: 'OFFICE_TIMETABLE_RECIPIENTS_REQUIRED' },
  );

  // An official with a separate account reads the request exhibit filed with the case.
  const elsewhereAccount = randomUUID();
  const elsewhere = office.as(
    'procedure-official',
    { personId: judge.personId, caseIds: [earlyCase] },
    elsewhereAccount,
  );
  const ownProof = [documentRef(office.upload(undefined, elsewhereAccount))];
  office.draft(elsewhere, draft({ ...review(early), evidenceRefs: ownProof }));
  // The timetable check runs before the copy delivery check and refuses its paper in its first condition, with its
  // own code, although the same review without it is drafted (above and below).
  const { officeCopyDelivery } = office.unfiledPapers();
  assert.deepEqual(draftRefusal(office, actor, draft({ ...review(early), officeCopyDelivery })), {
    status: 409,
    code: 'OFFICE_TIMETABLE_RULE_REQUIRED',
  });

  const { decision } = office.decide(actor, judge, earlyCase, timetable, {
    ruleRefs,
    effects: (target) => [office.manualEffect(target, review(early))],
  });
  const [effect] = decision.proposal.effects;
  const unserved = { receipt: office.manualReceipt(actor, decision, effect) };
  assert.deepEqual(office.refusal(actor, 'RecordDecisionApplication', unserved, earlyCase), {
    status: 409,
    code: 'OFFICE_TIMETABLE_NOTICE_REQUIRED',
  });
  office.serve(actor, judge, decision);
  const applied = office.applyManual(actor, decision, effect);
  office.confirm(actor, decision, [applied.id]);
  assert.equal(office.read(actor, 'decision-status', decision.decisionId).effectStatus, 'APPLIED');
  assert.equal(office.desk(actor, earlyCase).deskActions.canCloseResolved, true);
  office.submit(actor, 'CloseProcedureCase', office.closePayload(actor, earlyCase), earlyCase);
  assert.equal(office.caseOf(earlyCase).lifecycle, 'CLOSED');
});

function appliedPostponement(world, postponedUntil) {
  const { office, judge, organizer, reporter, postponement } = world;
  const { run } = world;
  const previous = office.upload(),
    disruption = office.upload();
  const request = propose(office, organizer, { evidence: [previous, disruption] });
  const filePostponement = () =>
    office.file({
      caseKind: 'SCHEDULE_VARIATION',
      reportedByRef: reporter,
      evidenceRefs: [...office.refs, ...[request.exhibit, request.changeDigest, previous, disruption].map(documentRef)],
    });
  const caseId = filePostponement(),
    plainCase = filePostponement();
  const actor = office.official(judge, [caseId, plainCase], { manualOutcomeOwner: office.owner });
  const paper = {
    officePostponement: {
      scheduleProposalId: request.proposalId,
      requestDocumentDigest: request.exhibit,
      expectedScheduleRevision: '0',
      revisedScheduleRevision: '1',
      previousTimetableDigest: previous,
      disruptionEvidenceDigest: disruption,
      revisedTimetableDigest: request.changeDigest,
      postponedUntil,
      affectedRecipientRefs: [reporter],
    },
  };
  const runTarget = {
    targetKind: 'RUN',
    targetId: run.runId,
    ownerNodeId: office.config.nodeId,
    ownerEpoch: office.config.ownerEpoch,
    expectedRevision: '0',
  };
  const postpone = (onCase, extension = {}) => {
    const target = office.caseTarget(onCase);
    return {
      affectedTargets: [target, runTarget],
      effects: [
        office.manualEffect(target, { ...paper, ...extension }),
        {
          effectId: randomUUID(),
          kind: 'CHANGE_LIFECYCLE',
          target: runTarget,
          payload: { runId: run.runId, action: 'POSTPONE', expectedLifecycleEpoch: '0' },
        },
      ],
    };
  };

  // A run postponement needs a policy with the postponement rule.
  const plainCut = hear(office, actor, plainCase, world.plain);
  assert.deepEqual(
    draftRefusal(office, actor, office.proposal(plainCase, plainCut, world.plain, postpone(plainCase))),
    {
      status: 409,
      code: 'OFFICE_POSTPONEMENT_RULE_REQUIRED',
    },
  );

  const cut = hear(office, actor, caseId, postponement);
  // The case exhibits also include the request itself. It cannot stand in for the disruption evidence.
  const substituted = { ...paper.officePostponement, disruptionEvidenceDigest: request.exhibit };
  const changed = postpone(caseId, { officePostponement: substituted });
  const unsupported = office.proposal(caseId, cut, postponement, {
    ruleRefs: [world.postponementRule],
    ...changed,
    effects: [...changed.effects].reverse(),
  });
  assert.deepEqual(draftRefusal(office, actor, unsupported), {
    status: 409,
    code: 'OFFICE_POSTPONEMENT_SOURCE_MISMATCH',
  });
  // The postponement check runs before the copy delivery check and refuses its paper in its first condition, with
  // its own code, although the same postponement without it is drafted (below).
  const { officeCopyDelivery } = office.unfiledPapers();
  assert.deepEqual(
    draftRefusal(
      office,
      actor,
      office.proposal(caseId, cut, postponement, {
        ruleRefs: [world.postponementRule],
        ...postpone(caseId, { officeCopyDelivery }),
      }),
    ),
    { status: 409, code: 'OFFICE_POSTPONEMENT_RULE_REQUIRED' },
  );
  const proposal = office.draft(
    actor,
    office.proposal(caseId, cut, postponement, { ruleRefs: [world.postponementRule], ...postpone(caseId) }),
  );
  const issue = (consultationIds) => {
    const payload = office.issuePayload(proposal, postponement, judge);
    return { ...payload, authority: { ...payload.authority, consultationIds } };
  };
  assert.deepEqual(office.refusal(actor, 'IssueDecision', issue([]), caseId), {
    status: 409,
    code: 'CONSULTATION_MISSING',
  });
  const advice = office.submit(
    office.official(world.adviser, [caseId]),
    'RecordConsultation',
    {
      ...example('RecordConsultation'),
      caseId,
      consultedAppointmentId: world.adviser.appointmentId,
      appointmentGeneration: world.adviser.generation,
      proposalId: proposal.proposalId,
      proposalDigest: proposal.proposalDigest,
      evidenceCutDigest: cut.cutDigest,
    },
    caseId,
  );
  const decision = office.read(
    actor,
    'decisions',
    office.submit(actor, 'IssueDecision', issue([advice.id]), caseId).id,
  );
  const status = () => office.read(actor, 'decision-status', decision.decisionId);
  assert.equal(status().effectStatus, 'MANUAL_RECONCILIATION_REQUIRED');
  assert.deepEqual(status().pendingTargetIds, [caseId, run.runId]);

  // The manual outcome needs the revised timetable, then service, then the organizer's run change.
  const [manual] = decision.proposal.effects;
  const report = (evidenceRefs) => ({ receipt: office.manualReceipt(actor, decision, manual, { evidenceRefs }) });
  const revised = [documentRef(request.changeDigest)];
  assert.deepEqual(office.refusal(actor, 'RecordDecisionApplication', report(office.refs), caseId), {
    status: 409,
    code: 'OFFICE_POSTPONEMENT_PAPER_REQUIRED',
  });
  assert.deepEqual(office.refusal(actor, 'RecordDecisionApplication', report(revised), caseId), {
    status: 409,
    code: 'OFFICE_TIMETABLE_NOTICE_REQUIRED',
  });
  office.serve(actor, judge, decision);
  assert.deepEqual(office.refusal(actor, 'RecordDecisionApplication', report(revised), caseId), {
    status: 409,
    code: 'APPLICATION_STATUS_STALE',
  });

  const change = {
    ...office.command(
      'ChangeRunLifecycle',
      {
        runId: run.runId,
        action: 'POSTPONE',
        expectedLifecycleEpoch: '0',
        decisionId: decision.decisionId,
        reason: 'Postponed under the issued ruling.',
      },
      run.runId,
    ),
    expectedControlRevision: '0',
  };
  // A ruling whose stored record no longer matches its issuance (a damaged ledger, made here by lifting the
  // immutability trigger) is refused like a missing order, not as an internal error.
  const { db } = office.store;
  const servedPolicy = /** @type {any} */ (
    db
      .prepare("SELECT rowid,record FROM procedure_records WHERE kind='decision-notice-policy' AND id=?")
      .get(decision.decisionId)
  );
  const trigger = /** @type {any} */ (
    db.prepare("SELECT sql FROM sqlite_schema WHERE name='preserve_procedure_update'").get()
  ).sql;
  db.exec('DROP TRIGGER preserve_procedure_update');
  const damage = (record) =>
    db.prepare('UPDATE procedure_records SET record=? WHERE rowid=?').run(record, servedPolicy.rowid);
  damage(JSON.stringify({ ...JSON.parse(servedPolicy.record), decisionDigest: 'sha256:' + '0'.repeat(64) }));
  let refused;
  try {
    office.store.submit(organizer, Buffer.from(JSON.stringify({ ...change, commandId: randomUUID() })));
  } catch (error) {
    refused = problem(error);
  }
  assert.deepEqual(refused && [refused.status, refused.body.code, refused.body.message, refused.body.retryable], [
    409,
    'SCHEDULED_POSTPONEMENT_REQUIRED',
    'Issued decision does not match its procedure record',
    false,
  ]);
  damage(servedPolicy.record);
  db.exec(trigger);
  assert.equal(office.store.submit(organizer, Buffer.from(JSON.stringify(change))).phase, 'COMMITTED');
  const postponed = office.read(organizer, 'runs', run.runId);
  assert.equal(postponed.state, 'POSTPONED');
  assert.equal(postponed.controlRevision, '1');
  assert.deepEqual(status().pendingTargetIds, [caseId]);
  const runReceipt = office.read(actor, 'application-receipts', change.commandId);
  assert.equal(runReceipt.targetId, run.runId);
  assert.equal(runReceipt.resultingRevision, '1');

  const applied = office.submit(actor, 'RecordDecisionApplication', report(revised), caseId);
  assert.deepEqual(
    office.refusal(actor, 'ConfirmDecisionApplication', office.confirmPayload(decision, [applied.id]), caseId),
    { status: 409, code: 'APPLICATION_RECEIPT_SET_MISMATCH' },
  );
  office.confirm(actor, decision, [applied.id, change.commandId]);
  assert.equal(status().effectStatus, 'APPLIED');
  assert.equal(office.desk(actor, caseId).deskActions.canCloseResolved, true);
  office.submit(actor, 'CloseProcedureCase', office.closePayload(actor, caseId), caseId);
  assert.equal(office.caseOf(caseId).lifecycle, 'CLOSED');
  return (
    plannedEnd,
    now = Date.now(),
    { mode = office.config.mode, grant = organizer, timetableDigest = request.changeDigest, issues = [] } = {},
  ) =>
    checkPostponedOfficeWindow(
      { ...office.config, mode },
      grant,
      { decisionId: decision.decisionId, timetableDigest },
      { plannedEnd, issues },
      now,
    );
}

test('a postponed window reports every independent issue in order without altering the original check', (t) => {
  const reopening = later(60000);
  const check = appliedPostponement(scheduleOffice(t), reopening);
  const issues = ['EXISTING_WINDOW_ISSUE'];
  const timetableDigest = digest('different timetable');
  const result = check(reopening, Date.now(), { mode: 'RECOVERY', grant: null, timetableDigest, issues });
  assert.deepEqual(issues, ['EXISTING_WINDOW_ISSUE']);
  assert.equal(result.coversWindow, false);
  assert.deepEqual(result.issues, [
    ...issues,
    'OFFICE_READ_ONLY',
    'POSTPONED_TIMETABLE_DIFFERS',
    'WINDOW_ENDS_BEFORE_POSTPONED_INTAKE',
    'ORGANIZER_GRANT_REQUIRED',
  ]);
  assert.equal(result.postponement.appointmentCheckedAt, reopening);
  assert.equal(result.postponement.suppliedDigest, timetableDigest);
  assert.equal('appointmentId' in result.postponement, false);
  assert.equal('appointmentGeneration' in result.postponement, false);

  const clean = check(later(120000));
  assert.equal(clean.coversWindow, true);
  assert.deepEqual(clean.issues, []);
  assert.ok(clean.postponement.appointmentId);
  assert.equal(clean.postponement.issuedManifestDigest, clean.postponement.currentManifestDigest);
});

test('an unavailable adoption requires review but keeps the issued rule digest and appointment evidence', (t) => {
  const world = scheduleOffice(t);
  const { office } = world;
  const check = appliedPostponement(world, later(60000));
  const original = check(later(120000));
  assert.equal(original.coversWindow, true);

  // Model a later, unverified copy in the private test ledger. Keep the original issuance intact.
  const manifest = { ...office.manifest, revision: '2', activation: 'UNVERIFIED' };
  office.store.db
    .prepare(
      `INSERT INTO authority_registry
     SELECT workspace,meet,kind,id,2,authority,principal,operation,?,recorded_at,approval,?,source_command
     FROM authority_registry WHERE workspace=? AND kind='rules' AND id=? AND version=1`,
    )
    .run(digest(manifest), JSON.stringify(manifest), office.config.workspaceId, manifest.manifestId);
  const result = check(later(120000));
  assert.equal(result.coversWindow, false);
  assert.deepEqual(result.issues, ['POSTPONEMENT_RULE_REVIEW_REQUIRED']);
  assert.equal(result.postponement.currentManifestDigest, null);
  assert.equal(result.postponement.issuedManifestDigest, original.postponement.issuedManifestDigest);
  assert.equal(result.postponement.appointmentId, original.postponement.appointmentId);
});

test('a served and applied postponement with no reopening time cannot confirm an intake window', (t) => {
  const check = appliedPostponement(scheduleOffice(t), null);
  const result = check(later(60000));
  assert.equal(result.coversWindow, false);
  assert.deepEqual(result.issues, ['POSTPONED_INTAKE_TIME_UNKNOWN']);
  assert.equal(result.postponement.appointmentCheckedAt, null);
});

test('the reopening check uses the full recorded time for the window and the organizer term', (t) => {
  const base = later(60000).slice(0, -1);
  const reopening = base + '4Z';
  const check = appliedPostponement(scheduleOffice(t, { validUntil: base + '5Z' }), reopening);
  const inside = check(base + '9Z');
  assert.deepEqual(inside.issues, []);
  assert.equal(inside.coversWindow, true);
  assert.equal(inside.postponement.appointmentCheckedAt, reopening);
  for (const end of [base + '3Z', reopening, base + '40Z']) {
    assert.deepEqual(check(end).issues, ['WINDOW_ENDS_BEFORE_POSTPONED_INTAKE']);
  }
  const laterCheck = Date.parse(reopening) + 1;
  const expired = check(new Date(laterCheck + 1000).toISOString(), laterCheck);
  assert.equal(expired.postponement.appointmentCheckedAt, new Date(laterCheck).toISOString());
  assert.deepEqual(expired.issues, ['ORGANIZER_MANDATE_AT_REOPENING']);
});

test('an organizer term ending exactly at the reopening cannot authorize the shift', (t) => {
  const reopening = later(60000).replace('Z', '4Z');
  const check = appliedPostponement(scheduleOffice(t, { validUntil: reopening }), reopening);
  const result = check(later(120000));
  assert.equal(result.coversWindow, false);
  assert.deepEqual(result.issues, ['ORGANIZER_MANDATE_AT_REOPENING']);
});

test('one manual outcome may carry a hall return together with a timetable review', (t) => {
  const world = scheduleOffice(t);
  const { office, judge, organizer, reporter, halls, custodian } = world;
  const minutes = office.upload();
  const request = propose(office, organizer);
  after(request.filing.filing.filedAt);
  const heldAt = new Date().toISOString();
  recordMeeting(office, world.recorder, world.meetingId, minutes, heldAt);
  const resourceId = randomUUID();
  const booking = signedOriginal(office, custodian, {
    kind: 'OFFICE_HALL_BOOKING',
    workspaceId: office.config.workspaceId,
    meetId: office.config.meetId,
    reservationId: randomUUID(),
    resourceIds: [resourceId],
  });
  const caseId = office.file({
    caseKind: 'SCHEDULE_VARIATION',
    reportedByRef: reporter,
    evidenceRefs: [...office.refs, ...[request.exhibit, request.changeDigest, minutes, booking].map(documentRef)],
  });
  const actor = office.official(judge, [caseId], { manualOutcomeOwner: office.owner });
  const paper = {
    evidenceRefs: [documentRef(booking)],
    officeHallReturn: { bookingDigest: booking, resourceId },
    officeTimetableReview: {
      scheduleProposalId: request.proposalId,
      requestDocumentDigest: request.exhibit,
      minutesDigest: minutes,
      expectedScheduleRevision: '0',
      subject: 'DOCUMENT_INTAKE',
      requestKind: 'ORDINARY',
      disposition: 'APPROVE_PAPER_REVISION',
      affectedRecipientRefs: [reporter],
    },
  };
  // Neither paper check excludes the other, so the combined outcome is drafted and issued.
  const { decision } = office.decide(actor, judge, caseId, halls, {
    ruleRefs: [world.timetableRule.ruleRef, world.hallRule.ruleRef],
    effects: (target) => [office.manualEffect(target, paper)],
  });
  const [effect] = decision.proposal.effects;
  const report = (evidenceRefs) => ({ receipt: office.manualReceipt(actor, decision, effect, { evidenceRefs }) });
  assert.deepEqual(office.refusal(actor, 'RecordDecisionApplication', report(office.refs), caseId), {
    status: 422,
    code: 'OFFICE_HALL_RELEASE_RECEIPT_REQUIRED',
  });
  const released = signedOriginal(office, custodian, {
    kind: 'OFFICE_HALL_RELEASED',
    order: hallReleaseOrder(office.config.workspaceId, decision, effect),
    releasedAt: new Date().toISOString(),
  });
  // With the venue's release, the application waits for service and reports the timetable notice code.
  assert.deepEqual(office.refusal(actor, 'RecordDecisionApplication', report([documentRef(released)]), caseId), {
    status: 409,
    code: 'OFFICE_TIMETABLE_NOTICE_REQUIRED',
  });
  office.serve(actor, judge, decision);
  const applied = office.submit(actor, 'RecordDecisionApplication', report([documentRef(released)]), caseId);
  office.confirm(actor, decision, [applied.id]);
  assert.equal(office.read(actor, 'decision-status', decision.decisionId).effectStatus, 'APPLIED');
});

test('a run change with a manual outcome meets the shared application checks in order', (t) => {
  const world = scheduleOffice(t);
  const { office, judge, run, plain } = world;
  const caseId = office.file({ caseKind: 'SCHEDULE_VARIATION', reportedByRef: world.reporter });
  const actor = office.official(judge, [caseId], { manualOutcomeOwner: office.owner });
  // Bound to this Node for referrals only: without any binding, RecordDecisionApplication is not offered at all.
  const unbound = office.official(judge, [caseId], { referralOwner: office.owner });
  const cut = hear(office, actor, caseId, plain);
  const target = office.caseTarget(caseId);
  const runTarget = { ...target, targetKind: 'RUN', targetId: run.runId, expectedRevision: '0' };
  const cancel = {
    effectId: randomUUID(),
    kind: 'CHANGE_LIFECYCLE',
    target: runTarget,
    payload: { runId: run.runId, action: 'CANCEL', expectedLifecycleEpoch: '0' },
  };
  const proposal = office.draft(
    actor,
    office.proposal(caseId, cut, plain, {
      affectedTargets: [target, runTarget],
      effects: [office.manualEffect(target), cancel],
    }),
  );
  const decision = office.issue(actor, proposal, plain, judge);
  const { decisionId } = decision;
  // A cancellation accompanied by a manual outcome is not a postponement.
  assert.throws(
    () =>
      checkPostponedOfficeWindow(
        office.config,
        world.organizer,
        { decisionId, timetableDigest: digest('timetable') },
        { plannedEnd: later(60000), issues: [] },
        Date.now(),
      ),
    /Select an issued records-office postponement/,
  );
  const [manual] = decision.proposal.effects;
  const { db } = office.store,
    workspace = office.config.workspaceId;
  const record = (principal, receipt) => office.refusal(principal, 'RecordDecisionApplication', { receipt }, caseId);
  const confirm = (principal, targetSetDigest) =>
    office.refusal(
      principal,
      'ConfirmDecisionApplication',
      { ...office.confirmPayload(decision, []), targetSetDigest },
      caseId,
    );
  const ownerEpoch = (epoch) => db.prepare('UPDATE procedure_owner SET epoch=?').run(epoch);
  // A request that fails every check at once is refused by the first; each step removes the fault of the check that
  // refused it. The stored proposal and outbox are changed (as later versions) to reach the checks on them; the
  // procedure owner changes epoch, the official has no owner binding and the receipt names another target set.
  const restoreDecision = alterRecord(db, workspace, 'decisions', decisionId, (value) => ({
    ...value,
    proposal: { ...value.proposal, findings: 'A finding added after issuance.' },
  }));
  const restoreOutbox = alterRecord(db, workspace, 'decision-outbox', decisionId, (value) => ({
    ...value,
    effects: [manual.effectId],
  }));
  ownerEpoch(randomUUID());
  const faulty = office.manualReceipt(actor, decision, manual, { targetSetDigest: digest('other targets') });
  assert.deepEqual(record(unbound, faulty), { status: 409, code: 'EFFECT_UNAVAILABLE' });
  // On a run change, the proposal check accepts the run target besides the case and checks the effect kinds only
  // against the policy.
  restoreDecision();
  assert.deepEqual(record(unbound, faulty), { status: 409, code: 'APPLICATION_OUTBOX_MISMATCH' });
  restoreOutbox();
  assert.deepEqual(record(unbound, faulty), { status: 409, code: 'TARGET_OWNER_STALE' });
  ownerEpoch(office.config.ownerEpoch);
  assert.deepEqual(record(unbound, faulty), { status: 403, code: 'TARGET_OWNER_MANDATE_REQUIRED' });
  // A confirmation is not checked against the owner binding.
  assert.deepEqual(confirm(unbound, faulty.targetSetDigest), { status: 409, code: 'TARGET_SET_MISMATCH' });
  assert.deepEqual(record(actor, faulty), { status: 409, code: 'TARGET_SET_MISMATCH' });
  // The manual outcome's own checks follow. Until the organizer applies the run change, the run is still pending, so
  // the manual receipt is refused at the status check and the confirmation lacks the run's receipt.
  assert.deepEqual(record(actor, office.manualReceipt(actor, decision, manual)), {
    status: 409,
    code: 'APPLICATION_STATUS_STALE',
  });
  assert.deepEqual(confirm(actor, digest(decision.proposal.affectedTargets)), {
    status: 409,
    code: 'APPLICATION_RECEIPT_SET_MISMATCH',
  });
});

/**
 * An office whose policies carry the paper rules in the combinations an edition admits: the eligibility rules
 * (selection withdrawal, entry category, roster) on ELIGIBILITY policies and the schedule rules (postponement,
 * timetable, hall return) on SCHEDULE_VARIATION policies. An edition cannot pin a policy with both a roster rule
 * and a schedule rule, since each rule requires its own decision kind.
 */
function paperRuleOffice(t) {
  const office = procedureOffice(t);
  const judge = office.appoint();
  const verifier = office.appoint();
  const adviser = office.appoint({ role: 'TECHNICAL_DELEGATE', eligibleFunctions: ['RecordConsultation'] });
  const clauses = Object.fromEntries(
    ['Withdrawal', 'Selection', 'Category', 'Roster', 'Postponement', 'Timetable', 'Halls'].map((name) => [
      name,
      office.clause(name),
    ]),
  );
  const deadline = fixedDeadline(office, later(3600000));
  const finals = {
    policyId: randomUUID(),
    purpose: 'FINAL_RESULTS',
    requiredOfficialRoles: ['RTS_JURY'],
    allowAnnotatedUnresolvedProtests: false,
    requireNoUninterpretedInput: true,
    requireReceiptCoverage: true,
    requireAllRelatedDecisionEffectsApplied: true,
    ruleRefs: [clauses.Selection],
    archivedSelection: { method: 'FIXED_PLACES_BY_ISSUED_RANK', places: 2, ruleRef: clauses.Selection },
  };
  const rules = {
    selectionWithdrawalRule: {
      scopeId: randomUUID(),
      roundId: randomUUID(),
      eventId: randomUUID(),
      ruleRef: clauses.Withdrawal,
      deadlinePolicyId: deadline.policyId,
      replacement: 'NEXT_ISSUED_RANK',
      filingClock: 'CENTRAL_RECEIPT_ENTRY',
    },
    entryCategoryRule: clauses.Category,
    officeRosterRule: {
      ruleRef: clauses.Roster,
      deadlinePolicyId: deadline.policyId,
      filingClock: 'CENTRAL_RECEIPT_ENTRY',
      amendments: 'PROSPECTIVE_ONLY',
    },
    officePostponementRule: clauses.Postponement,
    officeTimetableRule: {
      meetingId: randomUUID(),
      ruleRef: clauses.Timetable,
      ordinaryChanges: 'REVIEW_EARLY_RETURN_LATE',
    },
    officeHallReturnRule: { ruleRef: clauses.Halls, custodianKeyDigest: 'sha256:' + '1'.repeat(64) },
  };
  /** A policy of `decisionKind` with the named rules, citing their clauses. */
  const ruled = (decisionKind, names, changes = {}) =>
    office.policy({
      decisionKind,
      ruleRefs: [office.doc, ...Object.values(clauses)],
      ...Object.fromEntries(names.map((name) => [name, rules[name]])),
      ...changes,
    });
  const policies = {
    eligibility: ruled('ELIGIBILITY', []),
    withdrawals: ruled('ELIGIBILITY', ['selectionWithdrawalRule', 'entryCategoryRule', 'officeRosterRule']),
    categories: ruled('ELIGIBILITY', ['entryCategoryRule', 'officeRosterRule']),
    rosters: ruled('ELIGIBILITY', ['officeRosterRule']),
    postponements: ruled(
      'SCHEDULE_VARIATION',
      ['officePostponementRule', 'officeTimetableRule', 'officeHallReturnRule'],
      { requiredConsultationRoles: ['TECHNICAL_DELEGATE'] },
    ),
    timetables: ruled('SCHEDULE_VARIATION', ['officeTimetableRule', 'officeHallReturnRule']),
    halls: ruled('SCHEDULE_VARIATION', ['officeHallReturnRule']),
  };
  office.adopt(Object.values(policies), { deadlinePolicies: [deadline], publicationPolicies: [finals] });
  return { office, judge, verifier, adviser, policies };
}

/**
 * VerifyExternalDecision of a plain manual outcome on a new case routed under `policy`: the judge's ruling, filed by
 * the clerk, verified by an independent official with an account of their own. Returns the command's principal,
 * payload and case.
 */
function externalVerification({ office, judge, verifier, adviser }, policy) {
  const caseId = office.file({ caseKind: policy.decisionKind });
  const recordedAt = new Date().toISOString();
  const externalRecordId = office.submit(
    office.clerk,
    'RecordExternalDecisionEvidence',
    {
      caseId,
      claimedDeciders: [judge.personId],
      claimedDecisionTime: { occurredAt: null, recordedAt, uncertaintyMs: null, basis: 'DOCUMENT', evidenceRefs: [] },
      documentDigest: office.upload(),
      summary: 'The signed ruling of the jury member.',
    },
    caseId,
  ).id;
  const router = office.official(judge, [caseId]);
  office.route(router, caseId, policy.policyId);
  const cut = office.freeze(router, caseId, { evidenceIds: [externalRecordId] });
  const account = randomUUID();
  const evidence = [documentRef(office.upload(undefined, account))];
  const payload = {
    externalRecordId,
    proposedDecisionId: randomUUID(),
    proposal: office.proposal(caseId, cut, policy, {
      effects: [office.manualEffect(office.caseTarget(caseId), { evidenceRefs: evidence })],
    }),
    authorityPolicyId: policy.policyId,
    historicalAppointmentEvidence: evidence,
    authenticityEvidence: evidence,
  };
  const pin = ({ appointmentId, generation }) => ({ appointmentId, generation });
  const approval = {
    workspaceId: office.config.workspaceId,
    meetId: office.config.meetId,
    principalId: account,
    authorityId: verifier.appointingAuthorityId,
    operation: 'VerifyExternalDecision',
    payloadDigest: digest(payload),
    validFrom: later(-60000),
    validUntil: later(3600000),
    verifiedByPersonId: verifier.personId,
    verificationMethod: 'Compared the signed ruling with the appointment register.',
    evidenceRefs: evidence,
    externalDecisionReview: {
      sourceRecorderPersonId: randomUUID(),
      verifierAppointment: pin(verifier),
      policyRevision: policy.policyRevision,
      decisionFrom: recordedAt,
      decisionThrough: recordedAt,
      decidingAppointments: [pin(judge)],
      consultedAppointments: policy.requiredConsultationRoles.length ? [pin(adviser)] : [],
      reviewedExternalRecordIds: [externalRecordId],
      noticeStatus: 'NOT_DOCUMENTED',
      noticeEvidenceRefs: [],
      applicableRuleEvidenceRefs: evidence,
    },
  };
  const principal = {
    ...office.as('procedure-official', { personId: verifier.personId, caseIds: [caseId] }, account),
    authorityApprovals: [approval],
  };
  return { principal, payload, caseId };
}

test('an external decision under a paper rule is refused by the first rule checked', (t) => {
  const world = paperRuleOffice(t);
  const { office, policies } = world;
  const verify = (policy) => {
    const { principal, payload, caseId } = externalVerification(world, policy);
    return office.refusal(principal, 'VerifyExternalDecision', payload, caseId);
  };
  // Without a paper rule, the same verification records the decision.
  const plain = externalVerification(world, policies.eligibility);
  const verified = office.submit(plain.principal, 'VerifyExternalDecision', plain.payload, plain.caseId);
  assert.equal(office.read(plain.principal, 'decisions', verified.id).recordOrigin, 'VERIFIED_EXTERNAL_FACT');

  // The eligibility rules, in the order drafting checks them: selection withdrawal, entry category, roster.
  assert.deepEqual(verify(policies.withdrawals), { status: 409, code: 'SELECTION_WITHDRAWAL_RULE_REQUIRED' });
  assert.deepEqual(verify(policies.categories), { status: 409, code: 'ENTRY_CATEGORY_AUTHORITY_REQUIRED' });
  assert.deepEqual(verify(policies.rosters), { status: 409, code: 'ROSTER_RULING_SOURCE_REQUIRED' });
  // The schedule rules: the postponement and timetable rules refuse every external decision before the hall
  // booking check, which refuses one under a hall return rule with its own code.
  assert.deepEqual(verify(policies.postponements), { status: 409, code: 'OFFICE_POSTPONEMENT_RULE_REQUIRED' });
  assert.deepEqual(verify(policies.timetables), { status: 409, code: 'OFFICE_TIMETABLE_RULE_REQUIRED' });
  assert.deepEqual(verify(policies.halls), { status: 409, code: 'OFFICE_HALL_RETURN_RULE_REQUIRED' });
});
