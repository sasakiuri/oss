// SPDX-License-Identifier: Apache-2.0
// Characterizes the archive commands that read filed interval and equipment assessment papers, end to end through
// `archive.mjs`: check-filed-interval and assessment-papers. The exit status and the printed JSON envelope are the
// operator's contract.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';

import { archiveLedger, runArchive } from './support/archive-cli.mjs';
import { procedureOffice } from './support/procedure-office.mjs';
import { testDirectory } from './support/work-dir.mjs';

const sha256 = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const documentRef = (digest) => ({ kind: 'DOCUMENT', digest });
const keys = (value) => Object.keys(value).sort();
/** Uploads `value` as a JSON original of the office principal with the Saika media type `name`. */
const fileOriginal = (office, value, name) =>
  office.upload(Buffer.from(JSON.stringify(value)), undefined, `application/vnd.saika.${name}+json`);

/**
 * A case whose issued manual ruling cites interval papers for one attempt, and a case filed with equipment
 * assessment papers.
 */
function buildLedger(t) {
  const office = procedureOffice(t);
  const judge = office.appoint();
  const policy = office.policy();
  office.adopt([policy]);

  // A clean interval, an interval with overlapping credits, and one whose basis was never filed with the case.
  const attemptId = randomUUID();
  const intervalOriginal = office.upload(),
    freezeBasis = office.upload(),
    creditBasis = office.upload(),
    secondCredit = office.upload();
  const intervals = { clean: randomUUID(), overlapping: randomUUID(), unfiled: randomUUID() };
  const interval = (intervalId, kind, fromMs, untilMs, basisDigest) =>
    fileOriginal(
      office,
      { attemptId, intervalId, intervalDigest: intervalOriginal, basisDigest, kind, fromMs, untilMs },
      'filed-interval-accounting',
    );
  const intervalPapers = {
    freeze: interval(intervals.clean, 'DOCUMENTED_FREEZE', '0', '1000', freezeBasis),
    credit: interval(intervals.clean, 'ELAPSED_CREDIT', '1000', '3000', creditBasis),
    first: interval(intervals.overlapping, 'ELAPSED_CREDIT', '0', '2000', creditBasis),
    second: interval(intervals.overlapping, 'ELAPSED_CREDIT', '1000', '3000', secondCredit),
    unfiled: interval(intervals.unfiled, 'ELAPSED_CREDIT', '0', '1000', sha256(Buffer.from('Never filed'))),
  };
  const cited = Object.values(intervalPapers);
  const caseId = office.file({
    evidenceRefs: [
      ...office.refs,
      ...[intervalOriginal, freezeBasis, creditBasis, secondCredit, ...cited].map(documentRef),
    ],
  });
  const { decision } = office.decide(office.official(judge, [caseId]), judge, caseId, policy, {
    effects: (target) => [office.manualEffect(target, { evidenceRefs: cited.map(documentRef) })],
  });

  // Equipment assessments of one software edition, filed with their originals.
  const subjectDigest = sha256(Buffer.from('Target firmware 4.2'));
  const otherSubject = sha256(Buffer.from('Target firmware 4.3'));
  const communicationSource = office.upload(),
    interpretationSource = office.upload();
  const assessment = (subject, category, finding, sourceDigest) =>
    fileOriginal(
      office,
      { subjectDigest: subject, category, finding, sourceDigest, examinedAt: '2026-06-01T10:00:00.000Z' },
      'assessment-paper',
    );
  const assessmentPapers = {
    communication: assessment(subjectDigest, 'COMMUNICATION', 'SUPPORTED', communicationSource),
    supported: assessment(subjectDigest, 'INTERPRETATION', 'SUPPORTED', interpretationSource),
    disputed: assessment(subjectDigest, 'INTERPRETATION', 'NOT_SUPPORTED', interpretationSource),
    // The source of this paper is not part of the filing.
    unsourced: assessment(otherSubject, 'CALIBRATION', 'SUPPORTED', sha256(Buffer.from('Absent calibration'))),
  };
  const assessmentCaseId = office.file({
    evidenceRefs: [...Object.values(assessmentPapers), communicationSource, interpretationSource].map(documentRef),
  });
  return {
    office,
    decision,
    attemptId,
    intervals,
    intervalPapers,
    assessmentCaseId,
    assessmentPapers,
    subjectDigest,
    otherSubject,
  };
}

test('archive commands read filed interval and assessment papers', async (t) => {
  const world = buildLedger(t);
  const archive = await archiveLedger(world.office.config.database, testDirectory(t, 'interval-assessment'));
  const run = (...args) => runArchive(...args, '--sha256', archive.sha256);

  await t.test('check-filed-interval exits 0 only without overlapping credit', async () => {
    const check = (intervalId) =>
      run('check-filed-interval', archive.path, world.decision.decisionId, world.attemptId, intervalId);
    const clean = await check(world.intervals.clean);
    assert.equal(clean.status, 0, clean.stderr);
    assert.equal(clean.stderr, '');
    assert.deepEqual(keys(clean.output), [
      'archiveSha256',
      'archivedAt',
      'attemptId',
      'balance',
      'current',
      'decisionId',
      'decisionRevision',
      'intervalId',
      'overlaps',
      'papers',
      'state',
      'unsupportedAllowances',
    ]);
    assert.equal(clean.output.archiveSha256, archive.sha256);
    assert.equal(clean.output.archivedAt, archive.manifest.createdAt);
    assert.equal(clean.output.state, 'NO_OVERLAP_IN_FILED_PAPERS');
    assert.equal(clean.output.current, true);
    assert.equal(clean.output.decisionRevision, world.decision.decisionRevision);
    assert.deepEqual(clean.output.overlaps, []);
    assert.deepEqual(clean.output.unsupportedAllowances, []);
    assert.deepEqual(clean.output.balance, {
      documentedFreezeMs: '1000',
      filedElapsedCreditMs: '2000',
      uniqueElapsedOutsideFreezeMs: '2000',
      duplicateElapsedCreditMs: '0',
    });
    assert.deepEqual(
      clean.output.papers.map((paper) => [paper.kind, paper.documentDigest]),
      [
        ['DOCUMENTED_FREEZE', world.intervalPapers.freeze],
        ['ELAPSED_CREDIT', world.intervalPapers.credit],
      ],
    );

    const overlapping = await check(world.intervals.overlapping);
    assert.equal(overlapping.status, 2, overlapping.stderr);
    assert.deepEqual(keys(overlapping.output), keys(clean.output));
    assert.equal(overlapping.output.state, 'OVERLAPPING_CREDIT');
    assert.deepEqual(overlapping.output.overlaps, [
      { first: world.intervalPapers.first, second: world.intervalPapers.second, fromMs: '1000', untilMs: '2000' },
    ]);
    assert.deepEqual(overlapping.output.balance, {
      documentedFreezeMs: '0',
      filedElapsedCreditMs: '4000',
      uniqueElapsedOutsideFreezeMs: '3000',
      duplicateElapsedCreditMs: '1000',
    });

    const none = await check(randomUUID());
    assert.equal(none.status, 2, none.stderr);
    assert.equal(none.output.state, 'NO_INTERVAL_PAPERS');
    assert.equal(none.output.balance, null);

    const unfiled = await check(world.intervals.unfiled);
    assert.equal(unfiled.status, 1);
    assert.equal(unfiled.stdout, '');
    assert.equal(unfiled.stderr, 'Document absent from frozen case evidence');
  });

  await t.test('assessment-papers lists each category and exits 0 even for differing reports', async () => {
    const papers = await run('assessment-papers', archive.path, world.assessmentCaseId, world.subjectDigest);
    assert.equal(papers.status, 0, papers.stderr);
    assert.equal(papers.stderr, '');
    assert.deepEqual(keys(papers.output), ['archiveSha256', 'archivedAt', 'caseId', 'categories', 'subjectDigest']);
    assert.equal(papers.output.archiveSha256, archive.sha256);
    assert.equal(papers.output.archivedAt, archive.manifest.createdAt);
    assert.equal(papers.output.caseId, world.assessmentCaseId);
    assert.equal(papers.output.subjectDigest, world.subjectDigest);
    const states = Object.fromEntries(
      Object.entries(papers.output.categories).map(([category, { state }]) => [category, state]),
    );
    assert.deepEqual(states, {
      COMMUNICATION: 'REPORTED',
      INTERPRETATION: 'DIFFERING_REPORTS',
      SENSOR_INSPECTION: 'NO_REPORT',
      CALIBRATION: 'NO_REPORT',
      PHYSICAL_INSPECTION: 'NO_REPORT',
      EVENT_APPROVAL: 'NO_REPORT',
    });
    const [communication] = papers.output.categories.COMMUNICATION.reports;
    assert.deepEqual(keys(communication), [
      'category',
      'entryId',
      'examinedAt',
      'filedByPrincipalId',
      'finding',
      'paperDigest',
      'receiptNumber',
      'sourceDigest',
      'subjectDigest',
    ]);
    assert.equal(communication.paperDigest, world.assessmentPapers.communication);
    assert.equal(communication.entryId, null);
    assert.equal(communication.filedByPrincipalId, world.office.clerk.principalId);
    assert.equal(papers.output.categories.INTERPRETATION.reports.length, 2);

    const unsourced = await run('assessment-papers', archive.path, world.assessmentCaseId, world.otherSubject);
    assert.equal(unsourced.status, 1);
    assert.equal(unsourced.stdout, '');
    assert.equal(unsourced.stderr, 'Assessment requires its original evidence in the same filing');

    const unknown = await run('assessment-papers', archive.path, randomUUID(), world.subjectDigest);
    assert.equal(unknown.status, 1);
    assert.equal(unknown.stderr, 'Assessment case receipt unavailable');
  });
});
