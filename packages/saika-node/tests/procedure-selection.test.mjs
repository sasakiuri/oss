// SPDX-License-Identifier: Apache-2.0
// Eligibility rulings that rest on filed result papers: selection withdrawals, the advancement they authorize,
// and entry category corrections.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { receiptScopeKey } from '../src/procedure-validation.mjs';

import { officialFunctions, procedureOffice } from './support/procedure-office.mjs';

const sha256 = (text) => 'sha256:' + createHash('sha256').update(text).digest('hex');

/**
 * An office whose rule edition adopts a withdrawal rule for one final round, an entry category rule, a plain
 * eligibility policy and a reconsideration authority for the eligibility rulings.
 */
function selectionOffice(t) {
  const office = procedureOffice(t);
  const judge = office.appoint();
  const withdrawalClause = office.clause('Withdrawal before the final');
  const selectionClause = office.clause('Final selection');
  const categoryClause = office.clause('Registration category review');
  const round = { scopeId: randomUUID(), eventId: randomUUID(), roundId: randomUUID(), runId: randomUUID() };
  const deadline = {
    policyId: randomUUID(),
    trigger: 'FIXED_TIME',
    durationSeconds: null,
    fixedAt: new Date(Date.now() + 3600000).toISOString(),
    boundary: 'INCLUSIVE',
    ruleRefs: [withdrawalClause],
    lateReceiptHandling: 'RECORD_THEN_ADMISSIBILITY_REVIEW',
  };
  const finals = {
    policyId: randomUUID(),
    purpose: 'FINAL_RESULTS',
    requiredOfficialRoles: ['RTS_JURY'],
    allowAnnotatedUnresolvedProtests: false,
    requireNoUninterpretedInput: true,
    requireReceiptCoverage: true,
    requireAllRelatedDecisionEffectsApplied: true,
    ruleRefs: [selectionClause],
    archivedSelection: { method: 'FIXED_PLACES_BY_ISSUED_RANK', places: 2, ruleRef: selectionClause },
  };
  const withdrawals = office.policy({
    decisionKind: 'ELIGIBILITY',
    ruleRefs: [office.doc, withdrawalClause],
    selectionWithdrawalRule: {
      scopeId: round.scopeId,
      roundId: round.roundId,
      eventId: round.eventId,
      ruleRef: withdrawalClause,
      deadlinePolicyId: deadline.policyId,
      replacement: 'NEXT_ISSUED_RANK',
      filingClock: 'CENTRAL_RECEIPT_ENTRY',
    },
  });
  const categories = office.policy({
    decisionKind: 'ELIGIBILITY',
    ruleRefs: [office.doc, categoryClause],
    entryCategoryRule: categoryClause,
  });
  const plain = office.policy({ decisionKind: 'ELIGIBILITY' });
  const reconsideration = office.policy({
    decisionKind: 'RECONSIDERATION',
    permittedEffectKinds: ['AUTHORIZE_RECONSIDERATION'],
  });
  office.adopt([withdrawals, categories, plain, reconsideration], {
    appealPolicies: [office.appealPolicy({ reconsiderationAuthorityPolicyId: reconsideration.policyId })],
    deadlinePolicies: [deadline],
    publicationPolicies: [finals],
  });
  return { office, judge, round, withdrawals, categories, plain, reconsideration, withdrawalClause, categoryClause };
}

/** Uploads a filed paper as JSON and returns its DOCUMENT reference. */
function paper(office, value) {
  return { kind: 'DOCUMENT', digest: office.upload(Buffer.from(JSON.stringify(value))) };
}

/**
 * The papers of one withdrawal from an issued final list: the original and revised lists, the signed
 * withdrawal and the round status, plus variants for refusals. All are filed with the case.
 */
function withdrawalPapers(office, round) {
  const reporter = randomUUID();
  const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
  const publicationId = randomUUID(),
    documentDigest = sha256('Issued final standings ' + publicationId);
  const list = (entryIds, runId = round.runId) => ({
    publicationId,
    scopeId: round.scopeId,
    documentDigest,
    selectionRoundId: round.roundId,
    entryIds,
    nextRound: { roundId: round.roundId, runId, openingScores: [] },
  });
  const signedAt = new Date(Date.now() - 10000).toISOString();
  const withdrawal = {
    scopeId: round.scopeId,
    roundId: round.roundId,
    entryId: first,
    publicationId,
    signedByRef: reporter,
    declaration: 'WITHDRAW',
    signedAt,
  };
  const papers = {
    original: paper(office, list([first, second])),
    revised: paper(office, list([second, third])),
    withdrawal: paper(office, withdrawal),
    unsigned: paper(office, { ...withdrawal, signedByRef: randomUUID() }),
    otherRun: paper(office, list([second, third], randomUUID())),
    notAList: paper(office, { publicationId, entryIds: 'not a list' }),
  };
  const status = (changes) => ({
    scopeId: round.scopeId,
    roundId: round.roundId,
    runId: round.runId,
    reportedByRef: randomUUID(),
    observedAt: new Date(Date.now() - 5000).toISOString(),
    state: 'NOT_STARTED',
    withdrawalDigest: papers.withdrawal.digest,
    ...changes,
  });
  Object.assign(papers, {
    status: paper(office, status()),
    started: paper(office, status({ state: 'STARTED' })),
    byWithdrawer: paper(office, status({ reportedByRef: reporter })),
  });
  const filing = { reportedByRef: reporter, evidenceRefs: [...office.refs, ...Object.values(papers)] };
  return { papers, entryId: first, filing };
}

/** A manual outcome that withdraws the entry with the given papers. */
function withdrawalEffect(office, target, papers, entryId, changes = {}) {
  const cited = [papers.original, papers.revised, papers.withdrawal, papers.status];
  return office.manualEffect(target, {
    evidenceRefs: cited,
    selectionWithdrawal: {
      entryId,
      originalListDigest: papers.original.digest,
      revisedListDigest: papers.revised.digest,
      withdrawalDigest: papers.withdrawal.digest,
      roundStatusDigest: papers.status.digest,
    },
    ...changes,
  });
}

test('a selection withdrawal draft checks the adopted rule, the frozen papers and the round before the issued standings', (t) => {
  const { office, judge, round, withdrawals, plain, withdrawalClause } = selectionOffice(t);
  const { papers, entryId, filing } = withdrawalPapers(office, round);
  const caseId = office.file({ caseKind: 'ELIGIBILITY', ...filing });
  const actor = office.official(judge, [caseId]);
  office.route(actor, caseId, withdrawals.policyId);
  const cut = office.freeze(actor, caseId);
  const target = office.caseTarget(caseId);
  const draft = (selection = {}, payload = {}, changes = {}) => {
    const effect = withdrawalEffect(office, target, papers, entryId, payload);
    Object.assign(effect.payload.selectionWithdrawal, selection);
    const proposal = office.proposal(caseId, cut, withdrawals, {
      ruleRefs: [withdrawalClause],
      effects: [effect],
      ...changes,
    });
    return office.refusal(actor, 'DraftDecision', { proposal }, caseId);
  };

  // Consistent papers reach the archived standings. This office issued no final results, and the reader's
  // refusal becomes a review requirement.
  assert.deepEqual(draft(), { status: 409, code: 'SELECTION_WITHDRAWAL_STANDINGS_REVIEW_REQUIRED' });

  // The routed rule applies to every draft, and the paper is the only extension on its single effect.
  assert.deepEqual(draft({}, {}, { ruleRefs: [office.doc] }), {
    status: 409,
    code: 'SELECTION_WITHDRAWAL_RULE_REQUIRED',
  });
  const plainDraft = office.proposal(caseId, cut, withdrawals, { ruleRefs: [withdrawalClause] });
  assert.deepEqual(office.refusal(actor, 'DraftDecision', { proposal: plainDraft }, caseId), {
    status: 409,
    code: 'SELECTION_WITHDRAWAL_RULE_REQUIRED',
  });
  const correction = {
    eventId: round.eventId,
    entryId,
    originalDigest: papers.original.digest,
    revisedDigest: papers.revised.digest,
  };
  assert.deepEqual(draft({}, { entryCategoryCorrection: correction }), {
    status: 409,
    code: 'SELECTION_WITHDRAWAL_RULE_REQUIRED',
  });
  // The withdrawal check runs first among the paper checks and refuses each other served extension in its first
  // condition, with its own code, although the same draft without it reaches the standings (above). The extension's
  // contents are never read. A hall return is not excluded: the draft still reaches the standings.
  const { officeHallReturn, ...served } = office.unfiledPapers();
  for (const [key, value] of Object.entries(served))
    assert.deepEqual(draft({}, { [key]: value }), { status: 409, code: 'SELECTION_WITHDRAWAL_RULE_REQUIRED' }, key);
  assert.deepEqual(draft({}, { officeHallReturn }), {
    status: 409,
    code: 'SELECTION_WITHDRAWAL_STANDINGS_REVIEW_REQUIRED',
  });

  // Each paper is a frozen DOCUMENT exhibit of the case that matches the others.
  const minutes = [papers.original, papers.revised, papers.withdrawal, papers.status].map((ref) => ({
    ...ref,
    kind: 'SIGNED_MINUTES',
  }));
  assert.deepEqual(draft({}, { evidenceRefs: minutes }), {
    status: 409,
    code: 'SELECTION_WITHDRAWAL_SOURCE_MISMATCH',
  });
  const unfiled = paper(office, { note: 'A list nobody filed' });
  assert.deepEqual(
    draft(
      { revisedListDigest: unfiled.digest },
      { evidenceRefs: [papers.original, unfiled, papers.withdrawal, papers.status] },
    ),
    { status: 409, code: 'SELECTION_WITHDRAWAL_SOURCE_MISMATCH' },
  );
  assert.deepEqual(
    draft(
      { withdrawalDigest: papers.unsigned.digest },
      { evidenceRefs: [papers.original, papers.revised, papers.unsigned, papers.status] },
    ),
    { status: 409, code: 'SELECTION_WITHDRAWAL_SOURCE_MISMATCH' },
  );
  // A filed document that is not a selection list is refused as an invalid record.
  assert.deepEqual(
    draft(
      { revisedListDigest: papers.notAList.digest },
      { evidenceRefs: [papers.original, papers.notAList, papers.withdrawal, papers.status] },
    ),
    { status: 422, code: 'INVALID_RECORD' },
  );

  // The round must not have started, and its status comes from someone other than the withdrawing party.
  for (const status of [papers.started, papers.byWithdrawer])
    assert.deepEqual(
      draft(
        { roundStatusDigest: status.digest },
        { evidenceRefs: [papers.original, papers.revised, papers.withdrawal, status] },
      ),
      { status: 409, code: 'SELECTION_WITHDRAWAL_ROUND_REVIEW_REQUIRED' },
    );
  assert.deepEqual(
    draft(
      { revisedListDigest: papers.otherRun.digest },
      { evidenceRefs: [papers.original, papers.otherRun, papers.withdrawal, papers.status] },
    ),
    { status: 409, code: 'SELECTION_WITHDRAWAL_RUN_MISMATCH' },
  );

  // A policy without the rule cannot rule on a withdrawal.
  const otherId = office.file({ caseKind: 'ELIGIBILITY', ...filing });
  const other = office.official(judge, [otherId]);
  office.route(other, otherId, plain.policyId);
  const otherCut = office.freeze(other, otherId);
  const misrouted = office.proposal(otherId, otherCut, plain, {
    effects: [withdrawalEffect(office, office.caseTarget(otherId), papers, entryId)],
  });
  assert.deepEqual(office.refusal(other, 'DraftDecision', { proposal: misrouted }, otherId), {
    status: 409,
    code: 'SELECTION_WITHDRAWAL_RULE_REQUIRED',
  });
});

test('advancement is confirmed only on the current ruling of a withdrawal policy by a mandated official', (t) => {
  const { office, judge, plain, reconsideration } = selectionOffice(t);
  const caseId = office.file({ caseKind: 'ELIGIBILITY' });
  const permitCaseId = office.file({ caseKind: 'RECONSIDERATION' });
  const actor = office.official(judge, [caseId, permitCaseId], { reconsiderationOwner: office.owner });
  const { decision: first } = office.decide(actor, judge, caseId, plain);
  const confirm = (decisionId, { principal = actor, targetId } = {}) => {
    const payload = {
      advancementId: randomUUID(),
      resultCandidateIds: [randomUUID()],
      startListDigest: sha256('Revised start list'),
      authorityDecisionId: decisionId,
      expectedAdvancementRevision: '0',
    };
    return office.refusal(principal, 'ConfirmAdvancement', payload, targetId ?? payload.advancementId);
  };
  assert.deepEqual(confirm(first.decisionId, { targetId: caseId }), {
    status: 422,
    code: 'COMMAND_TARGET_MISMATCH',
  });
  assert.deepEqual(confirm(randomUUID()), { status: 404, code: 'NOT_FOUND' });
  assert.deepEqual(confirm(first.decisionId), { status: 409, code: 'ADVANCEMENT_APPROVAL_REQUIRED' });
  const clerkOnly = office.appoint({
    eligibleFunctions: officialFunctions.filter((name) => name !== 'ConfirmAdvancement'),
  });
  assert.deepEqual(confirm(first.decisionId, { principal: office.official(clerkOnly, [caseId]) }), {
    status: 403,
    code: 'MANDATE_REQUIRED',
  });

  // A reconsidered ruling is no longer the case's decision.
  const source = office.caseOf(caseId);
  const target = office.caseTarget(caseId);
  const { decision: permit } = office.decide(actor, judge, permitCaseId, reconsideration, {
    affectedTargets: [target],
    effects: [
      {
        effectId: randomUUID(),
        kind: 'AUTHORIZE_RECONSIDERATION',
        target,
        payload: { decisionId: first.decisionId, permittedScopeDigest: receiptScopeKey(source.scope) },
      },
    ],
  });
  const [effect] = permit.proposal.effects;
  const applied = office.submit(
    actor,
    'RecordDecisionApplication',
    {
      receipt: office.applicationReceipt(permit, effect, {
        resultingRevision: String(BigInt(target.expectedRevision) + 1n),
      }),
    },
    permitCaseId,
  );
  office.confirm(actor, permit, [applied.id]);
  const cut = office.freeze(actor, caseId);
  const reconsidered = office.draft(actor, office.proposal(caseId, cut, plain));
  const second = office.issue(actor, reconsidered, plain, judge);
  assert.equal(second.supersedesDecisionId, first.decisionId);
  assert.deepEqual(confirm(first.decisionId), { status: 409, code: 'DECISION_NOT_CURRENT' });
  assert.deepEqual(confirm(second.decisionId), { status: 409, code: 'ADVANCEMENT_APPROVAL_REQUIRED' });
});

test('an entry category correction compares the two frozen editions and is applied with the revised paper after service', (t) => {
  const { office, judge, categories, plain, categoryClause } = selectionOffice(t);
  const eventId = randomUUID(),
    entryId = randomUUID();
  const edition = { eventId, entryId, category: 'COMPETING', ageGroup: null, affiliation: 'East club', revision: '7' };
  const original = paper(office, edition),
    revised = paper(office, { ...edition, revision: '8', category: 'OOC' }),
    unchanged = paper(office, { ...edition, revision: '9' });
  const filing = { evidenceRefs: [...office.refs, original, revised, unchanged] };
  const caseId = office.file({ caseKind: 'ELIGIBILITY', ...filing });
  const actor = office.official(judge, [caseId], { manualOutcomeOwner: office.owner });
  office.route(actor, caseId, categories.policyId);
  const cut = office.freeze(actor, caseId);
  const proposal = (revision = revised, changes = {}, papers = {}) =>
    office.proposal(caseId, cut, categories, {
      ruleRefs: [categoryClause],
      effects: [
        office.manualEffect(office.caseTarget(caseId), {
          evidenceRefs: [original, revision],
          entryCategoryCorrection: {
            eventId,
            entryId,
            originalDigest: original.digest,
            revisedDigest: revision.digest,
          },
          ...papers,
        }),
      ],
      ...changes,
    });
  const refuse = (value) => office.refusal(actor, 'DraftDecision', { proposal: value }, caseId);
  assert.deepEqual(refuse(proposal(unchanged)), { status: 409, code: 'ENTRY_CATEGORY_SOURCE_MISMATCH' });
  assert.deepEqual(refuse(proposal(revised, { ruleRefs: [office.doc] })), {
    status: 409,
    code: 'ENTRY_CATEGORY_SOURCE_MISMATCH',
  });
  assert.deepEqual(refuse(office.proposal(caseId, cut, categories, { ruleRefs: [categoryClause] })), {
    status: 409,
    code: 'ENTRY_CATEGORY_SOURCE_MISMATCH',
  });

  // Without the adopted rule, the routed policy cannot correct a registration.
  const otherId = office.file({ caseKind: 'ELIGIBILITY', ...filing });
  const other = office.official(judge, [otherId]);
  office.route(other, otherId, plain.policyId);
  const otherCut = office.freeze(other, otherId);
  const unruled = office.proposal(otherId, otherCut, plain, {
    effects: [
      office.manualEffect(office.caseTarget(otherId), {
        evidenceRefs: [original, revised],
        entryCategoryCorrection: { eventId, entryId, originalDigest: original.digest, revisedDigest: revised.digest },
      }),
    ],
  });
  assert.deepEqual(office.refusal(other, 'DraftDecision', { proposal: unruled }, otherId), {
    status: 409,
    code: 'ENTRY_CATEGORY_SOURCE_MISMATCH',
  });

  // The correction check runs before the roster, timetable and copy delivery checks and refuses each of their papers
  // in its first condition, with its own code, although the same correction without it is drafted (below). A hall
  // return is not excluded: it passes the correction check and the hall check after it refuses it under this policy.
  const { officeHallReturn, ...served } = office.unfiledPapers();
  for (const [key, value] of Object.entries(served))
    assert.deepEqual(
      refuse(proposal(revised, {}, { [key]: value })),
      { status: 409, code: 'ENTRY_CATEGORY_SOURCE_MISMATCH' },
      key,
    );
  assert.deepEqual(refuse(proposal(revised, {}, { officeHallReturn })), {
    status: 409,
    code: 'OFFICE_HALL_RETURN_RULE_REQUIRED',
  });

  const accepted = office.draft(actor, proposal());
  const decision = office.issue(actor, accepted, categories, judge);
  const [effect] = decision.proposal.effects;
  const apply = (evidenceRefs) =>
    office.refusal(
      actor,
      'RecordDecisionApplication',
      { receipt: office.manualReceipt(actor, decision, effect, { evidenceRefs }) },
      caseId,
    );
  assert.deepEqual(apply(office.refs), { status: 409, code: 'ENTRY_CATEGORY_REVISED_PAPER_REQUIRED' });
  assert.deepEqual(apply([revised]), { status: 409, code: 'ENTRY_CATEGORY_NOTICE_REQUIRED' });
  office.serve(actor, judge, decision);
  const receipt = office.submit(
    actor,
    'RecordDecisionApplication',
    { receipt: office.manualReceipt(actor, decision, effect, { evidenceRefs: [revised] }) },
    caseId,
  );
  office.confirm(actor, decision, [receipt.id]);
  assert.equal(office.read(actor, 'decision-status', decision.decisionId).effectStatus, 'APPLIED');
  assert.equal(office.desk(actor, caseId).deskActions.canCloseResolved, true);
  office.submit(actor, 'CloseProcedureCase', office.closePayload(actor, caseId), caseId);
  assert.equal(office.caseOf(caseId).lifecycle, 'CLOSED');
});
