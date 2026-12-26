// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The venue results desk (src/venue-results-desk.mjs) called in process against a stub office: what each action
// reads, sends and returns, and which refusal a command line that fails several checks receives. The command lines
// themselves are pinned by command-line.test.mjs; desk-tools.test.mjs reads `status` from a real records office.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';

import { authorityPayloadDigest } from '../src/procedure-validation.mjs';
import { venueResultsDesk } from '../src/venue-results-desk.mjs';
import { resourceRef } from '../src/wire.mjs';

import { sha256, startStubOffice, wireSample } from './support/stub-office.mjs';

const office = await startStubOffice();
after(() => office.close());
beforeEach(() => office.reset());

/** @param {Record<string, any>} [caps] */
const enrollment = (caps) => office.enroll('desk', caps).file;
/** @param {any} value */
const write = (value) => office.file(randomUUID() + '.json', value);
const missing = () => join(office.dir, randomUUID() + '.json');
const enoent = (/** @type {string} */ file) => ({ message: `ENOENT: no such file or directory, open '${file}'` });
const ours = () => ({ workspaceId: office.workspaceId, meetId: office.meetId });
const evidence = { supportedCommands: ['BeginBlobUpload', 'CompleteBlobUpload'] };

test('status reads every page of the venue results of a scope from one snapshot', async () => {
  const file = enrollment();
  const scopeId = randomUUID();
  const path = 'result-scopes/' + scopeId + '/venue-results';
  const row = () => wireSample('VenueResultPage/properties/rows/items');
  const first = wireSample('VenueResultPage', { scopeId, rows: [row(), row()], next: '2' });
  const { snapshot, registerDigest, meetRevision } = first;
  const second = wireSample('VenueResultPage', { ...first, rows: [row()], next: null });
  const next = path + '?from=2&snapshot=' + encodeURIComponent(snapshot);
  office.reply(path, first);
  office.reply(next, second);
  assert.deepEqual(await venueResultsDesk('status', { enrollment: file, 'scope-id': scopeId }), {
    scopeId,
    registerDigest,
    meetRevision,
    snapshot,
    rows: [...first.rows, ...second.rows],
  });
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path, 'GET ' + next]);

  const status = (/** @type {string} */ enrolled = file) =>
    venueResultsDesk('status', { enrollment: enrolled, 'scope-id': scopeId });
  // The mode is judged on the first page, after reading it.
  office.reset();
  office.reply(path, wireSample('VenueResultPage', { ...first, next: null }));
  await assert.rejects(status(enrollment({ mode: 'RECOVERY' })), { message: 'Unexpected venue result scope or mode.' });
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  office.reply(path, wireSample('VenueResultPage', { ...first, scopeId: randomUUID() }));
  await assert.rejects(status(), { message: 'Unexpected venue result scope or mode.' });
  for (const page of [{ next: '1' }, { next: '3' }, { rows: [], next: '0' }]) {
    office.reply(path, wireSample('VenueResultPage', { ...first, ...page }));
    await assert.rejects(status(), { message: 'Invalid venue result continuation.' });
  }
  office.reply(path, first);
  for (const fields of [
    { scopeId: randomUUID() },
    { snapshot: sha256('another snapshot') },
    { registerDigest: sha256('another register') },
    { meetRevision: '7' },
  ]) {
    office.reply(next, { ...second, ...fields });
    await assert.rejects(status(), { message: 'Venue results changed during reading.' });
  }
  // A page that continues past its rows is refused on the next page.
  office.reply(next, { ...second, rows: [], next: '2' });
  await assert.rejects(status(), { message: 'Invalid venue result continuation.' });
  office.reset();
  await assert.rejects(venueResultsDesk('status', { enrollment: file, 'scope-id': 'scope' }), {
    message: 'Invalid Id.',
  });
  assert.deepEqual(office.sent(), ['GET capabilities']);
});

/** The archive receipt of input job `jobId` while its interpretation is pending, with `fields` merged in. */
function archiveReceipt(jobId, fields = {}) {
  const scopeId = randomUUID();
  return wireSample('ArchivedInputReceipt', {
    ...ours(),
    scopeId,
    entryIds: [randomUUID()],
    job: { jobId, resultRef: resourceRef('interpretations', jobId) },
    interpretation: { interpretationId: jobId, status: 'PENDING', affectedScopeIds: [scopeId] },
    ...fields,
  });
}

test('input-status returns the archive receipt of an input job in any mode', async () => {
  const file = enrollment({ mode: 'REPLAY' });
  const job = randomUUID();
  const path = 'resources/jobs/' + job + '/archived-input';
  const pending = archiveReceipt(job);
  office.reply(path, pending);
  assert.deepEqual(await venueResultsDesk('input-status', { enrollment: file, job }), pending);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  // A settled interpretation supersedes the job's own.
  const later = randomUUID();
  const settled = archiveReceipt(job, {
    job: { jobId: job, resultRef: resourceRef('interpretations', later) },
    interpretation: {
      interpretationId: later,
      status: 'SAME_MEANING',
      affectedScopeIds: [pending.scopeId],
      supersedesInterpretationId: job,
    },
    scopeId: pending.scopeId,
  });
  office.reply(path, settled);
  assert.deepEqual(await venueResultsDesk('input-status', { enrollment: file, job }), settled);
  for (const fields of [
    { workspaceId: randomUUID() },
    { meetId: randomUUID() },
    { job: { jobId: randomUUID(), resultRef: resourceRef('interpretations', job) } },
    { job: { jobId: job, resultRef: resourceRef('jobs', job) } },
    { job: { jobId: job, resultRef: null } },
    { job: { jobId: job, resultRef: resourceRef('interpretations', randomUUID()) } },
    { interpretation: { interpretationId: job, status: 'PENDING', affectedScopeIds: [randomUUID()] } },
    { interpretation: { interpretationId: job, status: 'SAME_MEANING', affectedScopeIds: [pending.scopeId] } },
  ]) {
    office.reply(path, wireSample('ArchivedInputReceipt', { ...pending, ...fields }));
    await assert.rejects(venueResultsDesk('input-status', { enrollment: file, job }), {
      message: 'Unexpected archive input receipt.',
    });
  }
});

test('compare-entry lists the changed values of an entry between a filed edition and the one before it', async () => {
  const file = enrollment({ mode: 'RECOVERY' });
  const entryId = randomUUID();
  const source = wireSample('Artifact');
  const filing = (/** @type {string} */ submissionId, /** @type {object} */ receipt, /** @type {any} */ result) =>
    wireSample('VenueEntryFiling', {
      entryId,
      receipt: wireSample('VenueSubmissionRecord', { ...ours(), submissionId, artifactRefs: [source], ...receipt }),
      result,
    });
  const firstId = randomUUID(),
    secondId = randomUUID();
  const earlier = filing(firstId, { meetRevision: '1' }, { resultRevisionId: randomUUID(), reportedResult: '98.4' });
  const { venueId, scopeId, scopeDigest } = earlier.receipt;
  const qualification = { status: 'DNF', sourceDigest: source.digest };
  const shared = { venueId, scopeId, scopeDigest, previousSubmissionId: firstId, meetRevision: '2' };
  const later = filing(secondId, shared, { resultRevisionId: randomUUID(), reportedResult: '99.1', qualification });
  const path = (/** @type {string} */ id) => `resources/venue-submissions/${id}/entries/${entryId}`;
  office.reply(path(secondId), later);
  office.reply(path(firstId), earlier);
  const compare = () => venueResultsDesk('compare-entry', { enrollment: file, submission: secondId, entry: entryId });
  assert.deepEqual(await compare(), {
    entryId,
    before: earlier,
    after: later,
    differences: [
      { field: 'reportedResult', before: '98.4', after: '99.1' },
      { field: 'status', before: undefined, after: 'DNF' },
      { field: 'sourceDigest', before: undefined, after: source.digest },
    ],
  });
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path(secondId), 'GET ' + path(firstId)]);
  // The first edition has no predecessor.
  office.reset();
  office.reply(path(firstId), earlier);
  const first = await venueResultsDesk('compare-entry', { enrollment: file, submission: firstId, entry: entryId });
  assert.deepEqual(first, {
    entryId,
    before: null,
    after: earlier,
    differences: [{ field: 'reportedResult', before: undefined, after: '98.4' }],
  });

  const refuse = async (
    /** @type {any} */ reply,
    /** @type {string} */ message,
    /** @type {any} */ previous = earlier,
  ) => {
    office.reply(path(secondId), reply);
    office.reply(path(firstId), previous);
    await assert.rejects(compare(), { message });
  };
  const elsewhere = 'The filing belongs to a different entry, edition or meet.';
  await refuse({ ...later, entryId: randomUUID() }, elsewhere);
  for (const field of ['submissionId', 'meetId', 'workspaceId'])
    await refuse({ ...later, receipt: { ...later.receipt, [field]: randomUUID() } }, elsewhere);
  await refuse(later, elsewhere, { ...earlier, receipt: { ...earlier.receipt, meetId: randomUUID() } });
  await refuse(
    { ...later, result: { ...later.result, qualification: { ...qualification, sourceDigest: sha256('unfiled') } } },
    'The qualification source is missing from the filed edition.',
  );
  const history = 'The previous filing belongs to a different venue or submission history.';
  for (const fields of [
    { venueId: randomUUID() },
    { scopeId: randomUUID() },
    { scopeDigest: sha256('scope') },
    { meetRevision: '2' },
  ])
    await refuse(later, history, { ...earlier, receipt: { ...earlier.receipt, ...fields } });
  await refuse({ ...later, result: null }, 'Neither edition contains a filing for this entry.', {
    ...earlier,
    result: null,
  });
});

test('entry-order returns the archived order of an entry under a decision, only to an active desk', async () => {
  const decision = randomUUID(),
    entry = randomUUID();
  const path = `resources/decisions/${decision}/entry-order?entryId=${entry}`;
  const order = wireSample('ArchivedEntryOrder', { ...ours(), decisionId: decision, input: { entryId: entry } });
  office.reply(path, order);
  /** @param {Record<string, any>} [caps] */
  const read = (caps) => venueResultsDesk('entry-order', { enrollment: enrollment(caps), decision, entry });
  assert.deepEqual(await read(), order);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  // The mode is judged after the order is read.
  office.reset();
  office.reply(path, order);
  await assert.rejects(read({ mode: 'RECOVERY' }), { message: 'Unexpected archived entry order.' });
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  for (const fields of [
    { decisionId: randomUUID() },
    { input: { ...order.input, entryId: randomUUID() } },
    { workspaceId: randomUUID() },
    { meetId: randomUUID() },
  ]) {
    office.reply(path, { ...order, ...fields });
    await assert.rejects(read(), { message: 'Unexpected archived entry order.' });
  }
});

test('candidate-sources returns the venue input cut a candidate command would use', async () => {
  // No command needs to be offered: the desk only reads.
  const file = enrollment();
  const cmd = office.command('CreateResultCandidate');
  const { scopeId, purpose, caseCoverageId } = cmd.payload;
  const path = `result-scopes/${scopeId}/candidate-sources?purpose=${purpose}&caseCoverageId=${caseCoverageId}`;
  const unconfirmed = { scopeId, coverageId: null, dependency: null, blockers: ['NO_CONFIRMATION'] };
  const confirmed = (coverageId = caseCoverageId) => ({
    scopeId,
    coverageId,
    blockers: [],
    dependency: { kind: 'CASE_COVERAGE', id: coverageId, revision: '1', digest: sha256('coverage') },
  });
  const cut = (/** @type {object} */ fields = {}) => {
    const { cutDigest: _digest, ...value } = wireSample('CandidateVenueSources', {
      workspaceId: office.workspaceId,
      scopeId,
      purpose,
      receipt: unconfirmed,
      cutDigest: sha256('cut'),
      ...fields,
    });
    return { ...value, cutDigest: authorityPayloadDigest(value) };
  };
  for (const receipt of [unconfirmed, confirmed()]) {
    office.reset();
    const sources = cut({ receipt });
    office.reply(path, sources);
    assert.deepEqual(await venueResultsDesk('candidate-sources', { enrollment: file, command: write(cmd) }), sources);
    assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  }
  for (const reply of [
    cut({ workspaceId: randomUUID() }),
    cut({ scopeId: randomUUID() }),
    cut({ purpose: 'FINAL_RESULTS' }),
    cut({ receipt: { ...unconfirmed, scopeId: randomUUID() } }),
    cut({ receipt: confirmed(randomUUID()) }),
    { ...cut(), cutDigest: sha256('another cut') },
  ]) {
    office.reply(path, reply);
    await assert.rejects(venueResultsDesk('candidate-sources', { enrollment: file, command: write(cmd) }), {
      message: 'The venue input cut differs from the requested basis.',
    });
  }
  // The command and mode are judged before anything is read; two failures give the same refusal.
  for (const [caps, command] of [
    [{ mode: 'RECOVERY' }, cmd],
    [{}, office.command('CreateResultCandidate', { workspaceId: randomUUID() })],
    [{}, office.command('SubmitVenueResult')],
    [{ mode: 'REPLAY' }, office.command('SubmitVenueResult', { workspaceId: randomUUID() })],
  ]) {
    office.reset();
    await assert.rejects(
      venueResultsDesk('candidate-sources', { enrollment: enrollment(caps), command: write(command) }),
      { message: 'Expected a candidate command for the active workspace.' },
    );
    assert.deepEqual(office.sent(), ['GET capabilities']);
  }
});

test('import-source and withdraw-input send the archived input command and return the receipt of its job', async () => {
  for (const [action, operation] of [
    ['import-source', 'ImportManualEvidence'],
    ['withdraw-input', 'CancelJob'],
  ]) {
    office.reset();
    const file = enrollment({ supportedCommands: [operation] });
    const cmd = office.command(operation);
    // The job is the command's target.
    office.accept(operation, 'jobs');
    const receipt = archiveReceipt(cmd.targetId);
    const path = 'resources/jobs/' + cmd.targetId + '/archived-input';
    office.reply(path, receipt);
    assert.deepEqual(await venueResultsDesk(action, { enrollment: file, command: write(cmd) }), receipt);
    assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands ' + operation, 'GET ' + path]);
    assert.deepEqual(office.commands(), [cmd]);
    office.accept(operation, 'jobs', randomUUID());
    await assert.rejects(venueResultsDesk(action, { enrollment: file, command: write(cmd) }), {
      message: 'Unexpected command acknowledgement.',
    });
    office.accept(operation, 'jobs');
    office.reply(path, archiveReceipt(randomUUID()));
    await assert.rejects(venueResultsDesk(action, { enrollment: file, command: write(cmd) }), {
      message: 'Unexpected archive input receipt.',
    });

    const other = operation === 'CancelJob' ? 'ImportManualEvidence' : 'CancelJob';
    const supportedCommands = [operation, other];
    for (const [caps, command] of [
      [{ mode: 'RECOVERY', supportedCommands }, cmd],
      [{ supportedCommands }, office.command(operation, { workspaceId: randomUUID() })],
      [{ supportedCommands }, office.command(other)],
      [{ supportedCommands: [other] }, cmd],
      [{ mode: 'REPLAY', supportedCommands: [] }, office.command(other)],
    ]) {
      office.reset();
      await assert.rejects(venueResultsDesk(action, { enrollment: enrollment(caps), command: write(command) }), {
        message: 'An authorized archived input command for this workspace is required.',
      });
      assert.deepEqual(office.sent(), ['GET capabilities']);
    }
    const absent = missing();
    await assert.rejects(
      venueResultsDesk(action, { enrollment: enrollment({ mode: 'RECOVERY' }), command: absent }),
      enoent(absent),
    );
  }
});

/** The upload requests of one original. */
const uploadRequests = (/** @type {string} */ uploadId) => [
  'POST commands BeginBlobUpload',
  'GET resources/blob-uploads/' + uploadId,
  'PUT blob-uploads/' + uploadId + '/content',
  'POST commands CompleteBlobUpload',
  'GET resources/blob-uploads/' + uploadId,
];

/** A venue submission whose manifest lists `artifactRefs`, by default for this workspace and meet. */
const submission = (
  /** @type {any[]} */ artifactRefs = [],
  { workspaceId = office.workspaceId, meetId = office.meetId } = {},
) => {
  const submissionId = randomUUID();
  return office.command('SubmitVenueResult', {
    workspaceId,
    targetId: submissionId,
    payload: { submissionId, manifest: { meetId, artifactRefs } },
  });
};
/** An archived input import whose `fields` name its files. */
const importCommand = (/** @type {object} */ payload = {}) => {
  const importId = randomUUID();
  return office.command('ImportManualEvidence', { targetId: importId, payload: { importId, ...payload } });
};

test('attach, attach-source and attach-source-index upload an original the reviewed command lists', async () => {
  const scope = write(wireSample('Scope', { meetId: office.meetId }));
  const bytes = (/** @type {string} */ text) => ({
    file: office.file(randomUUID(), text),
    digest: sha256(text),
    size: String(text.length),
  });
  const upload = async (/** @type {string} */ action, /** @type {any} */ cmd, /** @type {string} */ original) => {
    office.reset();
    // Uploading needs neither the submission nor the import operation.
    const result = await venueResultsDesk(action, {
      enrollment: enrollment(evidence),
      scope,
      command: write(cmd),
      file: original,
    });
    const [begin] = office.commands();
    assert.deepEqual(office.sent(), ['GET capabilities', ...uploadRequests(begin.payload.uploadId)]);
    return { result, mediaType: begin.payload.mediaType };
  };

  const sheet = bytes('Venue result sheet');
  const reviewed = wireSample('Artifact', {
    digest: sheet.digest,
    sizeBytes: sheet.size,
    mediaType: 'application/pdf',
  });
  assert.deepEqual(await upload('attach', submission([wireSample('Artifact'), reviewed]), sheet.file), {
    result: reviewed,
    mediaType: 'application/pdf',
  });
  const resized = { ...reviewed, sizeBytes: '1' };
  await assert.rejects(upload('attach', submission([resized]), sheet.file), {
    message: 'The original does not match a reviewed artifact digest and size.',
  });

  const [artifact, manifest, review] = ['Scanned score card', 'Record manifest', 'Scope review'].map(bytes);
  const sources = importCommand({
    sourceArtifactDigest: artifact.digest,
    recordManifestDigest: manifest.digest,
    scopeReview: { inputId: randomUUID(), documentDigest: review.digest },
  });
  for (const [original, mediaType] of /** @type {const} */ ([
    [artifact, 'application/octet-stream'],
    [manifest, 'application/vnd.saika.venue-results+json'],
    [review, 'application/json'],
  ]))
    assert.deepEqual(await upload('attach-source', sources, original.file), {
      result: { digest: original.digest, sizeBytes: original.size, mediaType },
      mediaType,
    });
  await assert.rejects(upload('attach-source', sources, sheet.file), {
    message: 'File does not match the reviewed import command.',
  });

  const index = bytes('{"records":[]}');
  const indexType = 'application/vnd.saika.archived-record-index+json';
  const listing = (/** @type {string} */ kind, digest = index.digest) =>
    importCommand({ evidenceRefs: [{ kind, digest }] });
  assert.deepEqual(await upload('attach-source-index', listing('DOCUMENT'), index.file), {
    result: { digest: index.digest, sizeBytes: index.size, mediaType: indexType },
    mediaType: indexType,
  });
  // The index must be listed as a document and fit one wire record.
  const large = bytes(' '.repeat(256 * 1024 + 1));
  for (const [cmd, original] of [
    [listing('SOURCE_SNAPSHOT'), index],
    [listing('DOCUMENT', sha256('another index')), index],
    [listing('DOCUMENT', large.digest), large],
  ])
    await assert.rejects(upload('attach-source-index', cmd, original.file), {
      message: 'List this archived record index as a document in the import command.',
    });
});

test('an attachment checks the command before the scope file, and the scope and enrollment before the original', async () => {
  const scope = write(wireSample('Scope', { meetId: office.meetId }));
  const original = office.file('sheet.pdf', 'Venue result sheet');
  const reviewed = submission();
  const imported = importCommand();
  const commandRefusal = { message: 'Expected a reviewed venue submission for the active workspace and meet.' };
  const evidenceRefusal = { message: 'An evidence enrollment for this meet is required.' };
  const attach = (
    /** @type {string} */ action,
    /** @type {Record<string, any>} */ caps,
    /** @type {object} */ fields,
  ) => venueResultsDesk(action, { enrollment: enrollment(caps), scope, file: original, ...fields });
  for (const action of ['attach', 'attach-source', 'attach-source-index']) {
    const own = action === 'attach' ? reviewed : imported;
    const wrong =
      action === 'attach'
        ? [
            imported,
            submission([], { workspaceId: randomUUID() }),
            { ...reviewed, targetId: randomUUID() },
            submission([], { meetId: randomUUID() }),
          ]
        : [reviewed, { ...imported, workspaceId: randomUUID() }, { ...imported, targetId: randomUUID() }];
    for (const cmd of wrong)
      await assert.rejects(attach(action, evidence, { command: write(cmd) }), commandRefusal, action);
    await assert.rejects(attach(action, { ...evidence, mode: 'RECOVERY' }, { command: write(own) }), commandRefusal);
    // The command is judged before the scope file is read and before the enrollment's upload commands.
    await assert.rejects(attach(action, {}, { command: write(wrong[0]), scope: missing() }), commandRefusal);
    for (const [caps, fields] of [
      [evidence, { scope: write(wireSample('Scope')) }],
      [{ supportedCommands: ['BeginBlobUpload'] }, {}],
      [{ supportedCommands: ['CompleteBlobUpload'] }, {}],
      // The scope and enrollment are judged before the original is opened.
      [{ supportedCommands: ['CompleteBlobUpload'] }, { file: missing() }],
    ]) {
      office.reset();
      await assert.rejects(attach(action, caps, { command: write(own), ...fields }), evidenceRefusal, action);
      assert.deepEqual(office.sent(), ['GET capabilities']);
    }
    const absent = missing();
    await assert.rejects(attach(action, evidence, { command: write(own), scope: absent }), enoent(absent));
    await assert.rejects(attach(action, { mode: 'RECOVERY' }, { command: absent, scope: missing() }), enoent(absent));
  }
});

test('submit sends the reviewed submission and returns the receipt of the same edition', async () => {
  const file = enrollment({ supportedCommands: ['SubmitVenueResult'] });
  const cmd = submission();
  const path = 'resources/venue-submissions/' + cmd.targetId;
  const { manifest } = cmd.payload;
  const receipt = (/** @type {object} */ fields = {}) =>
    wireSample('VenueSubmissionRecord', {
      ...ours(),
      submissionId: cmd.targetId,
      venueId: manifest.venueId,
      manifestDigest: authorityPayloadDigest(manifest),
      ...fields,
    });
  office.accept('SubmitVenueResult', 'venue-submissions');
  const recorded = receipt();
  office.reply(path, recorded);
  assert.deepEqual(await venueResultsDesk('submit', { enrollment: file, command: write(cmd) }), recorded);
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands SubmitVenueResult', 'GET ' + path]);
  assert.deepEqual(office.commands(), [cmd]);
  for (const fields of [
    { submissionId: randomUUID() },
    { workspaceId: randomUUID() },
    { meetId: randomUUID() },
    { venueId: randomUUID() },
    { manifestDigest: sha256('another manifest') },
  ]) {
    office.reply(path, receipt(fields));
    await assert.rejects(venueResultsDesk('submit', { enrollment: file, command: write(cmd) }), {
      message: 'The receipt differs from the submitted edition.',
    });
  }
  // A command that carries an owner attestation needs the same attestation on the receipt.
  const attestation = wireSample('VenueEditionAttestation');
  const attested = { ...cmd, payload: { ...cmd.payload, ownerAttestation: attestation } };
  office.reply(path, recorded);
  await assert.rejects(venueResultsDesk('submit', { enrollment: file, command: write(attested) }), {
    message: 'The receipt differs from the submitted edition.',
  });
  office.reply(path, receipt({ ownerAttestation: attestation }));
  assert.deepEqual(
    (await venueResultsDesk('submit', { enrollment: file, command: write(attested) })).ownerAttestation,
    attestation,
  );

  // The operation is judged after the reviewed command; an action the command line does not offer is refused the
  // same way (the command line refuses unknown actions first).
  for (const [action, caps] of /** @type {const} */ ([
    ['submit', { supportedCommands: ['CancelJob'] }],
    ['unknown', { supportedCommands: ['SubmitVenueResult'] }],
  ])) {
    office.reset();
    await assert.rejects(venueResultsDesk(action, { enrollment: enrollment(caps), command: write(cmd) }), {
      message: 'Venue submission is unavailable.',
    });
    assert.deepEqual(office.sent(), ['GET capabilities']);
  }
  await assert.rejects(
    venueResultsDesk('submit', {
      enrollment: enrollment({ mode: 'RECOVERY', supportedCommands: [] }),
      command: write(submission([], { workspaceId: randomUUID() })),
    }),
    { message: 'Expected a reviewed venue submission for the active workspace and meet.' },
  );
});

test('forward sends the submission with the attestation stored by the owner ledger', async () => {
  const desk = office.enroll('desk', { supportedCommands: ['SubmitVenueResult'] });
  const owner = office.enroll('owner');
  const stale = wireSample('VenueEditionAttestation');
  const cmd = submission();
  cmd.payload.ownerAttestation = stale;
  const command = write(cmd);
  const path = 'resources/venue-submissions/' + cmd.targetId;
  const { manifest } = cmd.payload;
  const record = (/** @type {object} */ fields = {}) =>
    wireSample('VenueSubmissionRecord', {
      ...ours(),
      submissionId: cmd.targetId,
      venueId: manifest.venueId,
      manifestDigest: authorityPayloadDigest(manifest),
      ...fields,
    });
  const attestation = wireSample('VenueEditionAttestation');
  const stored = record({ ownerAttestation: attestation });
  const answer = (/** @type {any} */ ownerReply, /** @type {any} */ deskReply = stored) =>
    office.reply(path, (/** @type {{ principalId: string }} */ { principalId }) =>
      principalId === owner.principalId ? ownerReply : deskReply,
    );
  answer(stored);
  office.accept('SubmitVenueResult', 'venue-submissions');
  const forward = (/** @type {object} */ fields = {}) =>
    venueResultsDesk('forward', { enrollment: desk.file, 'owner-enrollment': owner.file, command, ...fields });
  assert.deepEqual(await forward(), stored);
  // The owner's attestation replaces the one in the command file, which is left unchanged.
  assert.deepEqual(office.commands(), [{ ...cmd, payload: { ...cmd.payload, ownerAttestation: attestation } }]);
  assert.deepEqual(JSON.parse(readFileSync(command, 'utf8')).payload.ownerAttestation, stale);
  const by = (/** @type {string} */ principalId) => (principalId === owner.principalId ? 'owner ' : 'desk ');
  assert.deepEqual(
    office.requests.map((r, i) => by(r.principalId) + office.sent()[i]),
    [
      'desk GET capabilities',
      'owner GET capabilities',
      'owner GET ' + path,
      'desk POST commands SubmitVenueResult',
      'desk GET ' + path,
    ],
  );
  // The receipt must carry the forwarded attestation.
  answer(stored, record({ ownerAttestation: stale }));
  await assert.rejects(forward(), { message: 'The receipt differs from the submitted edition.' });

  const ownerRefusal = { message: 'The owner enrollment belongs to another meet or workspace.' };
  for (const fields of [{ mode: 'RECOVERY' }, { meetId: randomUUID() }, { workspaceId: randomUUID() }])
    await assert.rejects(forward({ 'owner-enrollment': office.enroll('owner', fields).file }), ownerRefusal);
  const { ownerAttestation: _attestation, ...unattested } = stored;
  for (const reply of [
    unattested,
    record({ ownerAttestation: attestation, submissionId: randomUUID() }),
    record({ ownerAttestation: attestation, workspaceId: randomUUID() }),
    record({ ownerAttestation: attestation, meetId: randomUUID() }),
    record({ ownerAttestation: attestation, venueId: randomUUID() }),
    record({ ownerAttestation: attestation, manifestDigest: sha256('another manifest') }),
  ]) {
    answer(reply);
    await assert.rejects(forward(), { message: 'The owner ledger has no attestation for this exact submission.' });
  }

  // The owner is consulted before the desk's own operation is judged.
  office.reset();
  answer(stored);
  const unable = office.enroll('desk', { supportedCommands: [] }).file;
  await assert.rejects(forward({ enrollment: unable }), { message: 'Venue submission is unavailable.' });
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET capabilities', 'GET ' + path]);
  await assert.rejects(
    forward({ enrollment: unable, 'owner-enrollment': office.enroll('owner', { meetId: randomUUID() }).file }),
    ownerRefusal,
  );
  // The reviewed command is judged before the owner enrollment is opened.
  await assert.rejects(
    forward({ command: write(submission([], { workspaceId: randomUUID() })), 'owner-enrollment': missing() }),
    {
      message: 'Expected a reviewed venue submission for the active workspace and meet.',
    },
  );
});
