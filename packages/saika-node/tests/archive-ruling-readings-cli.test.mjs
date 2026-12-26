// SPDX-License-Identifier: Apache-2.0
// Characterizes the archive commands that read the result readings cited by an issued manual ruling, end to end
// through `archive.mjs`: compare-filed-readings and export-observation-assessment. The exit status and the
// printed JSON envelope are the operator's contract.
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { authorityPayloadDigest } from '../src/procedure-validation.mjs';

import { archiveLedger, runArchive } from './support/archive-cli.mjs';
import { procedureOffice } from './support/procedure-office.mjs';
import { testDirectory } from './support/work-dir.mjs';

const sha256 = (bytes) => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const documentRef = (digest) => ({ kind: 'DOCUMENT', digest });
const keys = (value) => Object.keys(value).sort();
const media = (name) => `application/vnd.saika.${name}+json`;
/** Uploads `value` (JSON unless it is a Buffer) as an original of the office principal. */
const fileOriginal = (office, value, mediaType) =>
  office.upload(Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)), undefined, mediaType);

/**
 * A closed case whose applied and served manual ruling cites result readings, under a rule edition that designates
 * the device return and names a signed display policy as its calculation bundle.
 */
function buildLedger(t) {
  const office = procedureOffice(t);
  const { workspaceId, meetId } = office.config;
  const judge = office.appoint();

  // The display policy is the calculation bundle of the adopted edition. Its deadline sorts the observations.
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const source = {
    deviceId: 'Lane 7 target',
    outputRevision: '2026.1',
    originSourceId: randomUUID(),
    streamId: randomUUID(),
    sourceGeneration: randomUUID(),
  };
  const clock = { clockModelId: randomUUID(), clockEpoch: randomUUID() };
  const policyDigest = fileOriginal(
    office,
    {
      format: 'saika-archived-display-policy-v1',
      ruleRef: office.doc,
      ...source,
      unit: 'TENTH_POINTS',
      publicKey: publicKey.export({ type: 'spki', format: 'pem' }),
      observationDeadline: { fixedAt: '2026-06-01T12:00:00.000Z', boundary: 'INCLUSIVE', ...clock },
    },
    media('archived-display-policy'),
  );
  const policy = office.policy();
  office.adopt([policy], { calculationBundleDigest: policyDigest });

  /** A signed numerical return and its capture envelope for `entryId`. */
  function displayReturn(entryId, displayValue, occurredAt) {
    const eventId = randomUUID(),
      bindingSegmentId = randomUUID();
    const original = Buffer.from(
      JSON.stringify({
        workspaceId,
        meetId,
        entryId,
        observationId: eventId,
        ...source,
        bindingSegmentId,
        captureSeq: '1',
        unit: 'TENTH_POINTS',
        displayValue,
        observedTime: { ...clock, occurredAt, uncertaintyMs: '500' },
      }),
    );
    const originalDigest = fileOriginal(office, original, media('archived-display-return'));
    const envelope = {
      schemaVersion: '3.0',
      workspaceId,
      originSourceId: source.originSourceId,
      eventId,
      streamId: source.streamId,
      captureSeq: '1',
      recordKind: 'MEASUREMENT',
      bindingSegmentId,
      capturedAt: null,
      sourceOrder: null,
      payloadSchema: 'saika.archived-display-return.v1',
      data: { originalDigest, signature: sign('sha256', original, privateKey).toString('base64') },
    };
    const captureDigest = fileOriginal(
      office,
      { ...envelope, eventDigest: authorityPayloadDigest(envelope) },
      media('capture-record'),
    );
    return { entryId, originalDigest, captureDigest };
  }
  const reading = (entry, method, value) =>
    fileOriginal(
      office,
      {
        entryId: entry.entryId,
        sourceDigest: entry.captureDigest,
        method,
        profileDigest: policyDigest,
        unit: 'TENTH_POINTS',
        value,
      },
      media('filed-result-reading'),
    );
  // Timely, late, and within the stated uncertainty of the cutoff.
  const timely = displayReturn(randomUUID(), '10.5', '2026-06-01T11:00:00.000Z');
  const late = displayReturn(randomUUID(), '9.8', '2026-06-01T13:00:00.000Z');
  const uncertain = displayReturn(randomUUID(), '10.1', '2026-06-01T11:59:59.900Z');
  const readings = [
    reading(timely, 'DEVICE_REPORTED', '105'),
    reading(timely, 'NATIVE_VERIFIED', '105'),
    reading(late, 'DEVICE_REPORTED', '98'),
    reading(late, 'NATIVE_VERIFIED', '97'),
  ];

  // The policy, originals, captures and readings are all part of the frozen case.
  const caseId = office.file({
    evidenceRefs: [
      ...office.refs,
      ...[
        policyDigest,
        ...[timely, late, uncertain].flatMap((entry) => [entry.originalDigest, entry.captureDigest]),
        ...readings,
      ].map(documentRef),
    ],
  });
  const actor = office.official(judge, [caseId], { manualOutcomeOwner: office.owner });
  const { decision } = office.decide(actor, judge, caseId, policy, {
    effects: (target) => [office.manualEffect(target, { evidenceRefs: readings.map(documentRef) })],
  });
  office.serve(actor, judge, decision);
  const applied = office.applyManual(actor, decision, decision.proposal.effects[0]);
  office.confirm(actor, decision, [applied.id]);
  office.submit(actor, 'CloseProcedureCase', office.closePayload(actor, caseId), caseId);
  return { office, decision, timely, late, uncertain, readings, policyDigest };
}

test('archive commands read the result readings cited by a ruling under a device rule', async (t) => {
  const world = buildLedger(t);
  const dir = testDirectory(t, 'ruling-readings');
  const archive = await archiveLedger(world.office.config.database, dir);
  const { decisionId, decisionRevision } = world.decision;
  const run = (...args) => runArchive(...args, '--sha256', archive.sha256);
  const compare = (entryId, sourceDigest) =>
    run('compare-filed-readings', archive.path, decisionId, entryId, sourceDigest);

  await t.test('compare-filed-readings reports agreement with exit 0 and differences with exit 2', async () => {
    const agree = await compare(world.timely.entryId, world.timely.captureDigest);
    assert.equal(agree.status, 0, agree.stderr);
    assert.equal(agree.stderr, '');
    // DEVICE_REPORTED: no calculationBundleDigest in the envelope.
    assert.deepEqual(keys(agree.output), [
      'archiveSha256',
      'archivedAt',
      'authority',
      'current',
      'decisionId',
      'decisionRevision',
      'designated',
      'entryId',
      'manifestId',
      'manifestRevision',
      'readings',
      'sourceDigest',
      'state',
    ]);
    assert.equal(agree.output.archiveSha256, archive.sha256);
    assert.equal(agree.output.archivedAt, archive.manifest.createdAt);
    assert.equal(agree.output.state, 'REPORTED_VALUES_AGREE');
    assert.equal(agree.output.authority, 'DEVICE_REPORTED');
    assert.equal(agree.output.current, true);
    assert.equal(agree.output.decisionId, decisionId);
    assert.equal(agree.output.decisionRevision, decisionRevision);
    assert.equal(agree.output.manifestId, world.office.manifest.manifestId);
    assert.equal(agree.output.manifestRevision, '1');
    assert.deepEqual(
      agree.output.readings.map((r) => [r.method, r.value, r.documentDigest]),
      [
        ['DEVICE_REPORTED', '105', world.readings[0]],
        ['NATIVE_VERIFIED', '105', world.readings[1]],
      ],
    );
    assert.deepEqual(agree.output.designated, [agree.output.readings[0]]);

    const differ = await compare(world.late.entryId, world.late.captureDigest);
    assert.equal(differ.status, 2, differ.stderr);
    assert.deepEqual(keys(differ.output), keys(agree.output));
    assert.equal(differ.output.state, 'REPORTED_VALUES_DIFFER');

    const missing = await compare(world.uncertain.entryId, world.uncertain.captureDigest);
    assert.equal(missing.status, 2, missing.stderr);
    assert.equal(missing.output.state, 'DESIGNATED_READING_MISSING');
    assert.deepEqual(missing.output.readings, []);

    // An original that is not part of the frozen case is refused before any value is compared.
    const absent = await compare(world.timely.entryId, sha256(Buffer.from('Never filed')));
    assert.equal(absent.status, 1);
    assert.equal(absent.stdout, '');
    assert.equal(absent.stderr, 'Document absent from frozen case evidence');
  });

  await t.test(
    'export-observation-assessment writes one self-digested report and exits 0 for each disposition',
    async () => {
      const exported = async (entry, name, sourceDigest = entry.captureDigest) => {
        const destination = join(dir, name);
        const result = await run(
          'export-observation-assessment',
          archive.path,
          decisionId,
          entry.entryId,
          sourceDigest,
          destination,
        );
        return { ...result, destination };
      };
      const accepted = await exported(world.timely, 'accepted');
      assert.equal(accepted.status, 0, accepted.stderr);
      // The printed result names the report file only: no archive identity, as for export-legacy-ruling.
      assert.deepEqual(keys(accepted.output), ['bytes', 'file', 'sha256']);
      assert.equal(accepted.output.file, 'report/assessment.json');
      const bytes = readFileSync(join(accepted.destination, accepted.output.file));
      assert.equal(accepted.output.sha256, sha256(bytes).slice(7));
      assert.equal(accepted.output.bytes, bytes.length);
      const report = JSON.parse(bytes.toString('utf8'));
      assert.deepEqual(keys(report), [
        'archiveSha256',
        'archivedAt',
        'assessment',
        'authority',
        'capture',
        'comparison',
        'decisionId',
        'decisionRevision',
        'entryId',
        'manifestId',
        'manifestRevision',
        'original',
        'originalDigest',
        'policyDigest',
        'ruleRef',
        'sourceDigest',
      ]);
      assert.equal(report.archiveSha256, archive.sha256);
      assert.equal(report.archivedAt, archive.manifest.createdAt);
      assert.equal(report.authority, 'DEVICE_REPORTED');
      assert.equal(report.policyDigest, world.policyDigest);
      assert.equal(report.originalDigest, world.timely.originalDigest);
      assert.equal(report.sourceDigest, world.timely.captureDigest);
      assert.deepEqual(report.ruleRef, world.office.doc);
      assert.equal(report.comparison.state, 'REPORTED_VALUES_AGREE');
      assert.deepEqual(keys(report.assessment), [
        'disposition',
        'engineDigest',
        'evidenceRefs',
        'reason',
        'ruleFingerprint',
        'score',
      ]);
      assert.equal(report.assessment.disposition, 'ACCEPTED');
      assert.deepEqual(report.assessment.score, { scale: 'TENTHS', value: 105 });
      assert.equal(report.assessment.ruleFingerprint, world.decision.proposal.ruleManifestDigest);
      assert.equal(report.assessment.reason, 'The signed observation falls within the deadline of the issued rule.');
      assert.deepEqual(report.assessment.evidenceRefs, [
        { kind: 'DEVICE_RECORD', digest: world.timely.originalDigest },
        { kind: 'SOURCE_SNAPSHOT', digest: world.timely.captureDigest },
        { kind: 'DOCUMENT', digest: world.policyDigest },
      ]);

      // An excluded or held observation is still a successful export with a null score.
      for (const { entry, name, disposition } of [
        { entry: world.late, name: 'excluded', disposition: 'EXCLUDED' },
        { entry: world.uncertain, name: 'held', disposition: 'HELD' },
      ]) {
        const result = await exported(entry, name);
        assert.equal(result.status, 0, result.stderr);
        const filed = JSON.parse(readFileSync(join(result.destination, 'report', 'assessment.json'), 'utf8'));
        assert.equal(filed.assessment.disposition, disposition);
        assert.equal(filed.assessment.score, null);
      }

      // The original return of another entry is refused and no report directory is published.
      const mismatch = await exported(world.late, 'mismatch', world.timely.captureDigest);
      assert.equal(mismatch.status, 1);
      assert.equal(mismatch.stdout, '');
      assert.equal(mismatch.stderr, 'The original return and the registered observation differ.');
      assert.equal(existsSync(mismatch.destination), false);

      // The independently recorded archive digest is required before the archive is read.
      const unpinned = await runArchive(
        'export-observation-assessment',
        archive.path,
        decisionId,
        world.timely.entryId,
        world.timely.captureDigest,
        join(dir, 'unpinned'),
      );
      assert.equal(unpinned.status, 1);
      assert.equal(unpinned.stderr, 'Supply the independently recorded SHA-256 of the closed archive.');
      assert.equal(existsSync(join(dir, 'unpinned')), false);
    },
  );
});

test('compare-filed-readings adds the calculation bundle under a native rule and checks the designated profile', async (t) => {
  const office = procedureOffice(t);
  const judge = office.appoint();
  const policy = office.policy();
  // The rule document is the edition's calculation bundle.
  office.adopt([policy], { scoreAuthority: 'NATIVE_VERIFIED' });
  const adopted = office.doc.documentDigest;
  const superseded = office.upload(),
    capture = office.upload();
  const reading = (entryId, method, profileDigest) =>
    fileOriginal(
      office,
      { entryId, sourceDigest: capture, method, profileDigest, unit: 'TENTH_POINTS', value: '100' },
      media('filed-result-reading'),
    );
  const current = randomUUID(),
    stale = randomUUID();
  const readings = [
    reading(current, 'NATIVE_VERIFIED', adopted),
    reading(current, 'DEVICE_REPORTED', adopted),
    reading(stale, 'NATIVE_VERIFIED', superseded),
    reading(stale, 'DEVICE_REPORTED', superseded),
  ];
  const caseId = office.file({
    evidenceRefs: [...office.refs, ...[superseded, capture, ...readings].map(documentRef)],
  });
  const { decision } = office.decide(office.official(judge, [caseId]), judge, caseId, policy, {
    effects: (target) => [office.manualEffect(target, { evidenceRefs: readings.map(documentRef) })],
  });
  const archive = await archiveLedger(office.config.database, testDirectory(t, 'native-readings'));
  const compare = (entryId) =>
    runArchive(
      'compare-filed-readings',
      archive.path,
      decision.decisionId,
      entryId,
      capture,
      '--sha256',
      archive.sha256,
    );

  const agree = await compare(current);
  assert.equal(agree.status, 0, agree.stderr);
  assert.deepEqual(keys(agree.output), [
    'archiveSha256',
    'archivedAt',
    'authority',
    'calculationBundleDigest',
    'current',
    'decisionId',
    'decisionRevision',
    'designated',
    'entryId',
    'manifestId',
    'manifestRevision',
    'readings',
    'sourceDigest',
    'state',
  ]);
  assert.equal(agree.output.authority, 'NATIVE_VERIFIED');
  assert.equal(agree.output.calculationBundleDigest, adopted);
  assert.equal(agree.output.state, 'REPORTED_VALUES_AGREE');
  assert.deepEqual(
    agree.output.designated.map((r) => r.documentDigest),
    [readings[0]],
  );

  // Agreeing values under another profile still need review.
  const mismatch = await compare(stale);
  assert.equal(mismatch.status, 2, mismatch.stderr);
  assert.equal(mismatch.output.state, 'DESIGNATED_PROFILE_MISMATCH');
});
