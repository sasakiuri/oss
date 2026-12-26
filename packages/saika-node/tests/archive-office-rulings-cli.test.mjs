// SPDX-License-Identifier: Apache-2.0
// Characterizes the archive commands that read issued office rulings and filings, end to end through
// `archive.mjs`: public-ruling, eligibility-reviews, roster-history and inspect-collection. The exit status
// and the printed JSON envelope are the operator's contract.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { archiveCommand } from '../src/archive.mjs';
import { authorityPayloadDigest } from '../src/procedure-validation.mjs';

import { archiveLedger, runArchive } from './support/archive-cli.mjs';
import { procedureOffice } from './support/procedure-office.mjs';
import { testDirectory } from './support/work-dir.mjs';

const sha256 = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const documentRef = (digest) => ({ kind: 'DOCUMENT', digest });
const keys = (value) => Object.keys(value).sort();
const json = (value) => Buffer.from(JSON.stringify(value));

const publicExtract = {
  reference: 'Ruling 12',
  outcome: 'The request was referred.',
  reasons: 'The designated office must review this request.',
  reviewInstructions: 'Contact the registry for the adopted review procedure.',
};

function buildLedger(t) {
  const office = procedureOffice(t);
  const judge = office.appoint();
  // Policies: a ruling with a public extract, a registration correction with its paper reviews, and a team roster
  // ruling under a deadline that has not passed.
  const entryRule = office.clause('Registration and review');
  const rosterRule = office.clause('Team roster amendments');
  const deadline = {
    policyId: randomUUID(),
    trigger: 'FIXED_TIME',
    durationSeconds: null,
    fixedAt: new Date(Date.now() + 3600000).toISOString(),
    boundary: 'EXCLUSIVE',
    ruleRefs: [office.doc],
    lateReceiptHandling: 'RECORD_THEN_ADMISSIBILITY_REVIEW',
  };
  const disclosed = office.policy({ publicExtractRule: office.doc });
  const correction = office.policy({
    decisionKind: 'ELIGIBILITY',
    ruleRefs: [office.doc, entryRule],
    entryCategoryRule: entryRule,
  });
  const review = office.policy({ decisionKind: 'ELIGIBILITY' });
  const roster = office.policy({
    decisionKind: 'ELIGIBILITY',
    ruleRefs: [office.doc, rosterRule],
    officeRosterRule: {
      ruleRef: rosterRule,
      deadlinePolicyId: deadline.policyId,
      filingClock: 'CENTRAL_RECEIPT_ENTRY',
      amendments: 'PROSPECTIVE_ONLY',
    },
  });
  office.adopt([disclosed, correction, review, roster], { deadlinePolicies: [deadline] });
  const official = (caseId) => office.official(judge, [caseId], { manualOutcomeOwner: office.owner });
  /** Decides `caseId` under `policy`, serves the ruling and confirms its manual application. */
  function rule(caseId, policy, changes, receiptChanges = {}) {
    const actor = official(caseId);
    const { decision } = office.decide(actor, judge, caseId, policy, changes);
    office.serve(actor, judge, decision);
    const applied = office.applyManual(actor, decision, decision.proposal.effects[0], receiptChanges);
    office.confirm(actor, decision, [applied.id]);
    return decision;
  }

  // public-ruling: one decision with a public extract and one without; both stay open and unapplied.
  const publicCase = office.file();
  const { decision: published } = office.decide(official(publicCase), judge, publicCase, disclosed, {
    publicExtract,
  });
  const privateCase = office.file();
  const { decision: unpublished } = office.decide(official(privateCase), judge, privateCase, disclosed);

  // eligibility-reviews: two registration corrections. The first entry's three papers are each filed and decided;
  // the second entry has only its individual standings filed.
  const eventId = randomUUID();
  function correct(entryId) {
    const edition = {
      eventId,
      entryId,
      category: 'COMPETING',
      ageGroup: null,
      affiliation: 'East club',
      revision: '7',
    };
    const originalDigest = office.upload(json(edition));
    const revisedDigest = office.upload(json({ ...edition, category: 'OOC', revision: '8' }));
    const caseId = office.file({
      caseKind: 'ELIGIBILITY',
      evidenceRefs: [...office.refs, documentRef(originalDigest), documentRef(revisedDigest)],
    });
    const paper = {
      evidenceRefs: [documentRef(originalDigest), documentRef(revisedDigest)],
      entryCategoryCorrection: { eventId, entryId, originalDigest, revisedDigest },
    };
    return rule(
      caseId,
      correction,
      { ruleRefs: [entryRule], effects: (target) => [office.manualEffect(target, paper)] },
      { evidenceRefs: [documentRef(revisedDigest)] },
    );
  }
  const corrected = { entryId: randomUUID() },
    pending = { entryId: randomUUID() };
  corrected.decision = correct(corrected.entryId);
  pending.decision = correct(pending.entryId);
  /** Files the paper `recordKind` that cites `decision` for its entry, as its own eligibility case. */
  function fileReview({ decision, entryId }, recordKind) {
    const documentDigest = office.upload();
    const caseId = office.file({
      caseKind: 'ELIGIBILITY',
      evidenceRefs: [documentRef(documentDigest)],
      eligibilityReview: {
        decisionId: decision.decisionId,
        decisionRevision: decision.decisionRevision,
        // The canonical wire digest of the issued decision, as served.
        decisionDigest: authorityPayloadDigest(decision),
        entryId,
        recordKind,
        documentDigest,
      },
    });
    return { caseId, documentDigest };
  }
  const reviews = ['INDIVIDUAL_STANDINGS', 'TEAM_STANDINGS', 'SELECTION_LIST'].map((kind) => {
    const filed = fileReview(corrected, kind);
    rule(filed.caseId, review, {
      effects: (target) => [office.manualEffect(target, { evidenceRefs: [documentRef(filed.documentDigest)] })],
    });
    return filed;
  });
  fileReview(pending, 'INDIVIDUAL_STANDINGS');

  // roster-history: one approved amendment of a team roster, served and applied.
  const team = { eventId: randomUUID(), teamId: 'Team East' };
  const requestId = randomUUID();
  const basis = {
    ...team,
    revision: 1,
    source: 'FIRST_TEAM_RESULT',
    filed: [{ participantId: 'P-1', playerName: 'First Shooter' }],
    proposed: [{ participantId: 'P-2', playerName: 'Second Shooter' }],
    resultSources: [],
  };
  const expectedDigest = createHash('sha256').update(JSON.stringify(basis)).digest('hex');
  const rosterDocument = office.upload(
    json({
      format: 'saika-team-roster-request',
      version: 1,
      receipt: { request: { id: requestId, ...team, expectedDigest }, basis },
    }),
  );
  const rosterCase = office.file({
    caseKind: 'ELIGIBILITY',
    sourceReceiptNumber: requestId,
    evidenceRefs: [...office.refs, documentRef(rosterDocument)],
  });
  const change = {
    requestId,
    documentDigest: rosterDocument,
    ...team,
    baseRevision: '1',
    resultingRevision: '2',
    disposition: 'APPROVE_PROSPECTIVE_CHANGE',
  };
  const approval = rule(rosterCase, roster, {
    ruleRefs: [rosterRule],
    effects: (target) => [office.manualEffect(target, { officeRosterChange: change })],
  });

  // inspect-collection: one filing with a plan that requires a source and a plan with supplemental sources only.
  const segment = (requirement) => ({
    segmentId: randomUUID(),
    attemptId: randomUUID(),
    bindingId: randomUUID(),
    sourceInstanceId: randomUUID(),
    sourceGeneration: randomUUID(),
    streamId: randomUUID(),
    firstSeq: '1',
    requirement,
    closureBasisAllowed: ['DEVICE_SEAL'],
  });
  const plan = (requirement) => {
    const value = {
      workspaceId: office.config.workspaceId,
      meetId: office.config.meetId,
      planId: randomUUID(),
      scopeId: randomUUID(),
      segments: [segment(requirement)],
    };
    return { value, digest: office.upload(json(value), undefined, 'application/vnd.saika.collection-plan+json') };
  };
  const requiredPlan = plan('REQUIRED'),
    supplementalPlan = plan('SUPPLEMENTAL');
  const collectionCase = office.file({
    evidenceRefs: [requiredPlan, supplementalPlan].map((p) => documentRef(p.digest)),
  });

  return {
    office,
    published,
    unpublished,
    corrected,
    pending,
    reviews,
    team,
    approval,
    rosterCase,
    collectionCase,
    requiredPlan,
    supplementalPlan,
  };
}

test('archive commands read issued office rulings and their filings', async (t) => {
  const world = buildLedger(t);
  const dir = testDirectory(t, 'office-rulings');
  const archive = await archiveLedger(world.office.config.database, dir);
  const run = (...args) => runArchive(...args, '--sha256', archive.sha256);

  await t.test('public-ruling prints the extract with archivedAt but without archiveSha256', async () => {
    const extract = await run('public-ruling', archive.path, world.published.decisionId);
    assert.equal(extract.status, 0, extract.stderr);
    assert.equal(extract.stderr, '');
    assert.deepEqual(keys(extract.output), [
      'archivedAt',
      'disclosureRule',
      'outcome',
      'reasons',
      'reference',
      'review',
      'reviewInstructions',
    ]);
    assert.deepEqual(extract.output, {
      archivedAt: archive.manifest.createdAt,
      ...publicExtract,
      disclosureRule: { edition: world.office.doc.edition, clause: world.office.doc.clause },
      review: { ordinaryAppealAllowed: false, standing: ['ATHLETE'], deadline: null },
    });
    // The archive digest is optional for this command; the same extract is printed without it.
    const unpinned = await runArchive('public-ruling', archive.path, world.published.decisionId);
    assert.equal(unpinned.status, 0, unpinned.stderr);
    assert.deepEqual(unpinned.output, extract.output);

    const withheld = await run('public-ruling', archive.path, world.unpublished.decisionId);
    assert.equal(withheld.status, 1);
    assert.equal(withheld.stdout, '');
    assert.equal(withheld.stderr, 'Decision has no verified public extract');

    const unknown = await run('public-ruling', archive.path, randomUUID());
    assert.equal(unknown.status, 1);
    assert.equal(unknown.stderr, 'Issued decision unavailable');

    // A different archive digest is refused before the ledger is read.
    const wrongPin = await runArchive(
      'public-ruling',
      archive.path,
      world.published.decisionId,
      '--sha256',
      'a'.repeat(64),
    );
    assert.equal(wrongPin.status, 1);
    assert.equal(wrongPin.stdout, '');
    assert.equal(wrongPin.stderr, 'Snapshot does not match the expected archive digest');
  });

  await t.test('export-observation-assessment refuses a decision in an open case', async () => {
    const destination = join(dir, 'open-case');
    const refused = await run(
      'export-observation-assessment',
      archive.path,
      world.published.decisionId,
      randomUUID(),
      sha256(Buffer.from('capture')),
      destination,
    );
    assert.equal(refused.status, 1);
    assert.equal(refused.stdout, '');
    assert.equal(refused.stderr, 'Select the current issued decision in a closed case.');
    assert.equal(existsSync(destination), false);
  });

  await t.test(
    'eligibility-reviews confirms three decided papers with exit 0 and reports missing ones with 2',
    async () => {
      const confirmed = await run(
        'eligibility-reviews',
        archive.path,
        world.corrected.decision.decisionId,
        world.corrected.entryId,
      );
      assert.equal(confirmed.status, 0, confirmed.stderr);
      assert.deepEqual(keys(confirmed.output), [
        'archiveSha256',
        'archivedAt',
        'authority',
        'decisionDigest',
        'decisionId',
        'decisionRevision',
        'effectId',
        'effectStatus',
        'entryId',
        'evidenceCutDigest',
        'filings',
        'missingRecordKinds',
        'registrationCorrection',
        'reviewStatus',
        'ruleRefs',
        'scope',
        'sourceCaseId',
        'state',
      ]);
      const report = confirmed.output;
      assert.equal(report.archiveSha256, archive.sha256);
      assert.equal(report.state, 'PAPER_REVIEWS_CONFIRMED');
      assert.equal(report.effectStatus, 'APPLIED');
      assert.deepEqual(report.missingRecordKinds, []);
      assert.deepEqual(report.registrationCorrection.changedFields, ['category']);
      assert.deepEqual(
        report.filings.map((filing) => [filing.recordKind, filing.state, filing.reviewDecision.state]).sort(),
        [
          ['INDIVIDUAL_STANDINGS', 'FILED', 'CONFIRMED'],
          ['SELECTION_LIST', 'FILED', 'CONFIRMED'],
          ['TEAM_STANDINGS', 'FILED', 'CONFIRMED'],
        ],
      );
      // Filings are listed by case ID, each with the paper it cites.
      assert.deepEqual(
        report.filings.map((filing) => [filing.caseId, filing.documentDigest]),
        world.reviews.map((filed) => [filed.caseId, filed.documentDigest]).sort(),
      );
      assert.deepEqual(keys(report.filings[0]), [
        'caseId',
        'documentDigest',
        'lifecycle',
        'receiptNumber',
        'recordKind',
        'reviewDecision',
        'state',
      ]);

      const missing = await run(
        'eligibility-reviews',
        archive.path,
        world.pending.decision.decisionId,
        world.pending.entryId,
      );
      assert.equal(missing.status, 2, missing.stderr);
      assert.deepEqual(keys(missing.output), keys(confirmed.output));
      assert.equal(missing.output.state, 'REVIEW_FILINGS_MISSING');
      assert.deepEqual(missing.output.missingRecordKinds, ['TEAM_STANDINGS', 'SELECTION_LIST']);
      assert.deepEqual(
        missing.output.filings.map((filing) => [filing.recordKind, filing.state, filing.reviewDecision]),
        [['INDIVIDUAL_STANDINGS', 'FILED', null]],
      );

      const other = await run(
        'eligibility-reviews',
        archive.path,
        world.corrected.decision.decisionId,
        world.pending.entryId,
      );
      assert.equal(other.status, 1);
      assert.equal(other.stdout, '');
      assert.equal(
        other.stderr,
        'The issued decision contains no disqualification or entry category correction for this entry',
      );
    },
  );

  await t.test('roster-history exits 0 for an applied approval and 2 for an empty register', async () => {
    const history = await run('roster-history', archive.path, world.team.eventId, world.team.teamId);
    assert.equal(history.status, 0, history.stderr);
    assert.deepEqual(keys(history.output), [
      'archiveSha256',
      'archivedAt',
      'dispositions',
      'eventId',
      'latestApproval',
      'teamId',
    ]);
    assert.equal(history.output.archiveSha256, archive.sha256);
    assert.deepEqual(history.output.latestApproval, {
      decisionId: world.approval.decisionId,
      revision: '2',
      reviewRequired: false,
    });
    assert.equal(history.output.dispositions.length, 1);
    const [disposition] = history.output.dispositions;
    assert.equal(disposition.caseId, world.rosterCase);
    assert.equal(disposition.receiptNumber, world.office.caseOf(world.rosterCase).receiptNumber);
    assert.equal(disposition.disposition, 'APPROVE_PROSPECTIVE_CHANGE');
    assert.equal(disposition.filingTime, 'TIMELY');
    assert.equal(disposition.reviewRequired, false);
    assert.deepEqual(disposition.members, [{ participantId: 'P-2', playerName: 'Second Shooter' }]);
    assert.deepEqual(disposition.originalMembers, [{ participantId: 'P-1', playerName: 'First Shooter' }]);

    const empty = await run('roster-history', archive.path, world.team.eventId, 'Team West');
    assert.equal(empty.status, 2, empty.stderr);
    assert.deepEqual(empty.output, {
      archivedAt: archive.manifest.createdAt,
      archiveSha256: archive.sha256,
      eventId: world.team.eventId,
      teamId: 'Team West',
      latestApproval: null,
      dispositions: [],
    });

    // A blank team ID does not select the command at all: the usage text is printed.
    const blank = await run('roster-history', archive.path, world.team.eventId, ' ');
    assert.equal(blank.status, 1);
    assert.equal(blank.stdout, '');
    assert.match(blank.stderr, /^Usage: archive\.mjs /);
  });

  await t.test('inspect-collection exits 2 for an unobserved required segment', async () => {
    const required = await run('inspect-collection', archive.path, world.collectionCase, world.requiredPlan.digest);
    assert.equal(required.status, 2, required.stderr);
    // Without recorded seals the envelope has no unresolvedSealedSegmentIds.
    assert.deepEqual(keys(required.output), [
      'archiveSha256',
      'archivedAt',
      'caseId',
      'invalidRecords',
      'missingRequiredSegmentIds',
      'planDigest',
      'planId',
      'sources',
      'state',
    ]);
    const [segment] = world.requiredPlan.value.segments;
    assert.equal(required.output.archiveSha256, archive.sha256);
    assert.equal(required.output.state, 'REQUIRED_SOURCE_UNOBSERVED');
    assert.equal(required.output.planId, world.requiredPlan.value.planId);
    assert.deepEqual(required.output.missingRequiredSegmentIds, [segment.segmentId]);
    assert.equal(required.output.invalidRecords, 0);
    assert.deepEqual(required.output.sources, [{ segment, firstObserved: null }]);

    const supplemental = await run(
      'inspect-collection',
      archive.path,
      world.collectionCase,
      world.supplementalPlan.digest,
    );
    assert.equal(supplemental.status, 0, supplemental.stderr);
    const review = async (plan) =>
      (await archiveCommand(['inspect-collection', archive.path, world.collectionCase, plan.digest])).review;
    assert.equal(await review(world.requiredPlan), 1);
    assert.equal(await review(world.supplementalPlan), undefined);
    assert.deepEqual(keys(supplemental.output), keys(required.output));
    assert.equal(supplemental.output.state, 'NO_REQUIRED_SOURCES');
    assert.deepEqual(supplemental.output.missingRequiredSegmentIds, []);

    const unfiled = await run(
      'inspect-collection',
      archive.path,
      world.collectionCase,
      sha256(Buffer.from('other plan')),
    );
    assert.equal(unfiled.status, 1);
    assert.equal(unfiled.stdout, '');
    assert.equal(unfiled.stderr, 'The selected plan is not part of the original filing');
  });
});
