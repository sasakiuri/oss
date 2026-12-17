// SPDX-License-Identifier: MIT
// @ts-check
// The result candidate desk (src/result-candidate-desk.mjs) called in process against a stub office: what each
// action reads, sends and returns, and which refusal a command line that fails several checks receives. The
// command lines themselves are pinned by command-line.test.mjs.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { authorityPayloadDigest } from '../src/procedure-validation.mjs';
import { resultCandidateDesk } from '../src/result-candidate-desk.mjs';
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
const literal = (/** @type {string} */ text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const refusal = { message: 'This enrollment cannot perform the requested candidate operation.' };

/** A frozen candidate of this workspace with its digest. */
function candidate(fields = {}) {
  const { candidateDigest: _digest, ...value } = wireSample('ResultCandidate', {
    workspaceId: office.workspaceId,
    ...fields,
  });
  return { ...value, candidateDigest: authorityPayloadDigest(value) };
}
const html = Buffer.from('<!doctype html><title>Preliminary results</title>');
const artifact = (bytes = html, mediaType = 'text/html; charset=utf-8') =>
  wireSample('Artifact', { digest: sha256(bytes), sizeBytes: String(bytes.length), mediaType });

/** A reservation's queue review: `state`, a predecessor and the requesting person. */
function queueReview(jobId, state, predecessor = null, requestedByPersonId = null, jobRevision = '1') {
  return wireSample('CandidateQueueReview', {
    progress: { job: { jobId, state }, jobRevision },
    predecessor,
    requestedByPersonId,
  });
}
const assigned = (recordedState = 'RUNNING') => ({
  access: 'ASSIGNED',
  jobId: randomUUID(),
  jobRevision: '4',
  recordedState,
  requestedByPersonId: null,
  persistedParts: '3',
});

test('queue lists the actions an active desk may take on a waiting or running reservation', async () => {
  for (const [mode, state, predecessor, actions] of [
    ['ACTIVE', 'QUEUED', assigned(), ['REVIEW_EARLIER_JOB_BEFORE_CANCELLING', 'CANCEL_THIS_JOB_AT_RECORDED_REVISION']],
    [
      'ACTIVE',
      'RUNNING',
      { access: 'OTHER_ASSIGNMENT' },
      ['REFER_TO_RECORDS_OFFICE', 'CANCEL_THIS_JOB_AT_RECORDED_REVISION'],
    ],
    ['ACTIVE', 'RUNNING', null, ['CANCEL_THIS_JOB_AT_RECORDED_REVISION']],
    ['ACTIVE', 'SUCCEEDED', assigned(), []],
    ['RECOVERY', 'QUEUED', assigned(), []],
  ]) {
    office.reset();
    const job = randomUUID();
    const queue = queueReview(job, state, predecessor);
    office.reply('resources/jobs/' + job + '/queue', queue);
    assert.deepEqual(await resultCandidateDesk('queue', { enrollment: enrollment({ mode }), job }), {
      ...queue,
      actions,
    });
    assert.deepEqual(office.sent(), ['GET capabilities', 'GET resources/jobs/' + job + '/queue']);
  }
  // The reservation must be the one asked for.
  const job = randomUUID();
  office.reply('resources/jobs/' + job + '/queue', queueReview(randomUUID(), 'QUEUED'));
  await assert.rejects(resultCandidateDesk('queue', { enrollment: enrollment(), job }), {
    message: 'Unexpected candidate queue reservation.',
  });
  // The enrollment is checked before the job ID.
  office.reset();
  await assert.rejects(resultCandidateDesk('queue', { enrollment: enrollment(), job: 'job-1' }), {
    message: 'Invalid Id.',
  });
  assert.deepEqual(office.sent(), ['GET capabilities']);
});

test('queue prints its reservation as text with --format text and as JSON otherwise', async () => {
  const cli = fileURLToPath(new URL('../src/result-candidate-desk.mjs', import.meta.url));
  const file = enrollment();
  const person = randomUUID();
  const waiting = randomUUID(),
    referred = randomUUID(),
    finished = randomUUID();
  const earlier = assigned();
  const queued = assigned('QUEUED');
  const waitingQueue = queueReview(waiting, 'QUEUED', earlier, person, '2');
  office.reply('resources/jobs/' + waiting + '/queue', waitingQueue);
  office.reply(
    'resources/jobs/' + referred + '/queue',
    queueReview(referred, 'RUNNING', { access: 'OTHER_ASSIGNMENT' }),
  );
  office.reply('resources/jobs/' + finished + '/queue', queueReview(finished, 'SUCCEEDED', queued, person));
  const print = async (/** @type {string} */ job, /** @type {string[]} */ format) =>
    (await promisify(execFile)(process.execPath, [cli, 'queue', '--enrollment', file, '--job', job, ...format])).stdout;
  const [text, referral, done, json, plain] = await Promise.all([
    print(waiting, ['--format', 'text']),
    print(referred, ['--format', 'text']),
    print(finished, ['--format', 'text']),
    print(waiting, ['--format', 'json']),
    print(waiting, []),
  ]);
  assert.equal(
    text,
    [
      `Reservation ${waiting} · QUEUED · revision 2`,
      `Assigned to ${person}`,
      `Earlier reservation ${earlier.jobId} · recorded RUNNING · revision 4`,
      'Assigned to Records office · saved parts 3',
      'Current activity is unknown. Check the saved part count and revision again before intervening.',
      'To isolate a stalled job, verify its ID, revision and saved parts. Submit CancelJob for that earlier reservation with the checked revision and a reason.',
      `To withdraw only this reservation, submit CancelJob for ${waiting} at revision 2. Use cancel --enrollment FILE --command FILE.`,
      '',
    ].join('\n'),
  );
  assert.equal(
    referral,
    [
      `Reservation ${referred} · RUNNING · revision 1`,
      'Assigned to Records office',
      'Earlier reservation belongs to another assignment. Refer the wait to the records office.',
      `To withdraw only this reservation, submit CancelJob for ${referred} at revision 1. Use cancel --enrollment FILE --command FILE.`,
      '',
    ].join('\n'),
  );
  // A finished reservation still describes its recorded predecessor, without any action.
  assert.equal(
    done,
    [
      `Reservation ${finished} · SUCCEEDED · revision 1`,
      `Assigned to ${person}`,
      `Earlier reservation ${queued.jobId} · recorded QUEUED · revision 4`,
      'Assigned to Records office · saved parts 3',
      '',
    ].join('\n'),
  );
  // Without --format, and with --format json, the desk prints its result as indented JSON.
  const result = {
    ...waitingQueue,
    actions: ['REVIEW_EARLIER_JOB_BEFORE_CANCELLING', 'CANCEL_THIS_JOB_AT_RECORDED_REVISION'],
  };
  assert.equal(json, JSON.stringify(result, null, 2) + '\n');
  assert.equal(plain, json);
});

test('review returns a reservation without a result, and with its candidate once the job produced it', async () => {
  const file = enrollment({ mode: 'REPLAY' });
  const job = randomUUID();
  const path = 'resources/jobs/' + job + '/progress';
  const pending = wireSample('CandidateJobProgress', { job: { jobId: job } });
  office.reply(path, pending);
  // Review reads in any mode.
  assert.deepEqual(await resultCandidateDesk('review', { enrollment: file, job }), pending);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);

  const progress = (/** @type {object} */ fields = {}) =>
    wireSample('CandidateJobProgress', {
      ...pending,
      job: { ...pending.job, resultRef: resourceRef('result-candidates', pending.candidateId) },
      ...fields,
    });
  const frozen = (/** @type {object} */ fields = {}) =>
    candidate({
      candidateId: pending.candidateId,
      plannedPublicationId: pending.plannedPublicationId,
      result: { plannedEdition: pending.plannedEdition, sourceCutDigest: pending.job.inputDigest },
      ...fields,
    });
  const produced = progress();
  const value = frozen();
  office.reset();
  office.reply(path, produced);
  office.reply('resources/result-candidates/' + pending.candidateId, value);
  assert.deepEqual(await resultCandidateDesk('review', { enrollment: file, job }), { ...produced, candidate: value });
  assert.deepEqual(office.sent(), [
    'GET capabilities',
    'GET ' + path,
    'GET resources/result-candidates/' + pending.candidateId,
  ]);

  const refuse = async (/** @type {any} */ reply, /** @type {any} */ found, /** @type {string} */ message) => {
    office.reply(path, reply);
    office.reply('resources/result-candidates/' + pending.candidateId, found);
    await assert.rejects(resultCandidateDesk('review', { enrollment: file, job }), { message });
  };
  await refuse(
    wireSample('CandidateJobProgress', { job: { jobId: randomUUID() } }),
    value,
    'Unexpected candidate job.',
  );
  for (const resultRef of [resourceRef('jobs', pending.candidateId), resourceRef('result-candidates', randomUUID())])
    await refuse(progress({ job: { ...produced.job, resultRef } }), value, 'Unexpected candidate job result.');
  await refuse(
    produced,
    { ...value, plannedPublicationId: randomUUID() },
    'The frozen candidate identity or digest differs.',
  );
  for (const fields of [
    { plannedPublicationId: randomUUID() },
    { result: { plannedEdition: '2', sourceCutDigest: pending.job.inputDigest } },
    { result: { plannedEdition: pending.plannedEdition, sourceCutDigest: sha256('another cut') } },
  ])
    await refuse(produced, frozen(fields), 'The candidate differs from its reservation.');
});

test('inspect returns the frozen candidate of this workspace', async () => {
  const file = enrollment({ mode: 'RECOVERY' });
  const value = candidate();
  const path = 'resources/result-candidates/' + value.candidateId;
  office.reply(path, value);
  assert.deepEqual(await resultCandidateDesk('inspect', { enrollment: file, candidate: value.candidateId }), value);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  for (const other of [candidate({ workspaceId: randomUUID() }), { ...value, candidateDigest: sha256('other') }]) {
    office.reply(path, other);
    await assert.rejects(resultCandidateDesk('inspect', { enrollment: file, candidate: value.candidateId }), {
      message: 'The frozen candidate identity or digest differs.',
    });
  }
});

test('export writes the single HTML document of a candidate or a published edition to a new file', async () => {
  const file = enrollment({ mode: 'REPLAY' });
  const value = candidate({ artifacts: [artifact()] });
  const path = 'resources/result-candidates/' + value.candidateId;
  office.reply(path, value);
  office.reply(path + '/document', html);
  const output = join(office.dir, randomUUID() + '.html');
  const leftovers = () => readdirSync(office.dir).filter((name) => name.startsWith('.saika-candidate-'));
  assert.deepEqual(await resultCandidateDesk('export', { enrollment: file, candidate: value.candidateId, output }), {
    candidateId: value.candidateId,
    plannedPublicationId: value.plannedPublicationId,
    artifact: value.artifacts[0],
  });
  assert.deepEqual(readFileSync(output), html);
  assert.deepEqual(leftovers(), []);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path, 'GET ' + path + '/document']);

  // A published edition is read by its publication ID.
  office.reset();
  const publication = value.plannedPublicationId;
  office.reply('publications/' + publication + '/content', value);
  office.reply('publications/' + publication + '/document', html);
  const published = join(office.dir, randomUUID() + '.html');
  assert.deepEqual(
    await resultCandidateDesk('published-export', { enrollment: file, publication, output: published }),
    { candidateId: value.candidateId, plannedPublicationId: publication, artifact: value.artifacts[0] },
  );
  assert.deepEqual(readFileSync(published), html);
  assert.deepEqual(office.sent(), [
    'GET capabilities',
    'GET publications/' + publication + '/content',
    'GET publications/' + publication + '/document',
  ]);
  office.reply('publications/' + publication + '/content', candidate({ artifacts: [artifact()] }));
  await assert.rejects(resultCandidateDesk('published-export', { enrollment: file, publication, output: missing() }), {
    message: 'The frozen candidate identity or digest differs.',
  });

  // Only one HTML document is exported, and nothing is downloaded otherwise.
  for (const artifacts of [[], [artifact(), artifact()], [artifact(html, 'application/pdf')]]) {
    office.reset();
    const other = candidate({ artifacts });
    office.reply('resources/result-candidates/' + other.candidateId, other);
    const target = missing();
    await assert.rejects(
      resultCandidateDesk('export', { enrollment: file, candidate: other.candidateId, output: target }),
      { message: 'Unsupported candidate document.' },
    );
    assert.equal(existsSync(target), false);
    assert.deepEqual(office.sent(), ['GET capabilities', 'GET resources/result-candidates/' + other.candidateId]);
  }
  // An existing output is kept after the document was downloaded, and the temporary copy is removed.
  office.reset();
  office.reply(path, value);
  office.reply(path + '/document', html);
  writeFileSync(output, 'kept');
  await assert.rejects(resultCandidateDesk('export', { enrollment: file, candidate: value.candidateId, output }), {
    message: new RegExp(
      `^EEXIST: file already exists, link '.*/\\.saika-candidate-[^/]+/document' -> '${literal(output)}'$`,
    ),
  });
  assert.equal(readFileSync(output, 'utf8'), 'kept');
  assert.deepEqual(leftovers(), []);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path, 'GET ' + path + '/document']);
  // Bytes that differ from the artifact leave no output.
  office.reply(path + '/document', Buffer.from(html).fill(0x20));
  const target = missing();
  await assert.rejects(
    resultCandidateDesk('export', { enrollment: file, candidate: value.candidateId, output: target }),
    {
      message: 'Archived bytes failed digest verification.',
    },
  );
  assert.equal(existsSync(target), false);
  assert.deepEqual(leftovers(), []);
});

const actions = {
  cancel: 'CancelJob',
  approve: 'ApproveCandidate',
  certify: 'CertifyFinalResults',
  issue: 'IssuePreliminaryResults',
  post: 'RecordOfficialPosting',
  input: 'CreateResultCandidate',
  create: 'CreateResultCandidate',
};

test('a command action needs its own operation from an active enrollment that offers it', async () => {
  for (const [action, operation] of Object.entries(actions)) {
    const command = write(office.command(operation));
    const other = action === 'cancel' ? 'ApproveCandidate' : 'CancelJob';
    const supportedCommands = [operation, other];
    for (const [caps, file] of /** @type {[Record<string, any>, string][]} */ ([
      [{ mode: 'RECOVERY', supportedCommands }, command],
      [{ supportedCommands: [other] }, command],
      [{ supportedCommands }, write(office.command(operation, { workspaceId: randomUUID() }))],
      [{ supportedCommands }, write(office.command(other))],
      // Two failed checks give the same refusal.
      [{ mode: 'REPLAY', supportedCommands: [] }, write(office.command(other, { workspaceId: randomUUID() }))],
    ])) {
      office.reset();
      await assert.rejects(
        resultCandidateDesk(action, { enrollment: enrollment(caps), command: file }),
        refusal,
        action,
      );
      assert.deepEqual(office.sent(), ['GET capabilities'], action);
    }
    // The command file is read before the enrollment is judged.
    const absent = missing();
    await assert.rejects(
      resultCandidateDesk(action, { enrollment: enrollment({ mode: 'RECOVERY' }), command: absent }),
      enoent(absent),
    );
  }
  // An action the command line does not offer has no operation, so its command is refused like a wrong one; the
  // desk's own 'Unknown candidate operation.' is not reached (the command line refuses unknown actions first).
  const file = enrollment({ supportedCommands: ['CancelJob'] });
  for (const action of ['unknown', 'toString'])
    await assert.rejects(
      resultCandidateDesk(action, { enrollment: file, command: write(office.command('CancelJob')) }),
      refusal,
    );
  // Without a command file an unknown action fails on the missing path.
  await assert.rejects(resultCandidateDesk('unknown', { enrollment: file }), {
    code: 'ERR_INVALID_ARG_TYPE',
    message: 'The "path" argument must be of type string or an instance of Buffer or URL. Received undefined',
  });
});

test('create and cancel send the job command and return the reservation it produced', async () => {
  const file = enrollment({ supportedCommands: ['CreateResultCandidate', 'CancelJob'] });
  const cmd = office.command('CreateResultCandidate');
  const job = randomUUID();
  const path = 'resources/jobs/' + job + '/progress';
  const reserved = (/** @type {object} */ fields = {}) =>
    wireSample('CandidateJobProgress', {
      job: { jobId: job, commandId: cmd.commandId },
      candidateId: cmd.targetId,
      plannedPublicationId: cmd.payload.plannedPublicationId,
      ...fields,
    });
  // The job ID is the Node's; the candidate is the command's target.
  office.accept('CreateResultCandidate', 'jobs', job);
  const progress = reserved();
  office.reply(path, progress);
  assert.deepEqual(await resultCandidateDesk('create', { enrollment: file, command: write(cmd) }), progress);
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands CreateResultCandidate', 'GET ' + path]);
  assert.deepEqual(office.commands(), [cmd]);
  for (const fields of [
    { job: { jobId: job, commandId: randomUUID() } },
    { candidateId: randomUUID() },
    { plannedPublicationId: randomUUID() },
  ]) {
    office.reply(path, reserved(fields));
    await assert.rejects(resultCandidateDesk('create', { enrollment: file, command: write(cmd) }), {
      message: 'Unexpected candidate reservation.',
    });
  }

  // Cancelling returns the cancelled job's progress as the Node reports it.
  office.reset();
  const cancel = office.command('CancelJob', { payload: { jobId: job } });
  office.accept('CancelJob', 'jobs', job);
  const cancelled = wireSample('CandidateJobProgress', { job: { jobId: job, state: 'CANCEL_REQUESTED' } });
  office.reply(path, cancelled);
  assert.deepEqual(await resultCandidateDesk('cancel', { enrollment: file, command: write(cancel) }), cancelled);
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands CancelJob', 'GET ' + path]);
  // The acknowledgement must name the job of the command.
  office.accept('CancelJob', 'jobs', randomUUID());
  await assert.rejects(resultCandidateDesk('cancel', { enrollment: file, command: write(cancel) }), {
    message: 'Unexpected command acknowledgement.',
  });
  office.accept('CancelJob', 'jobs', job);
  office.reply(path, wireSample('CandidateJobProgress'));
  await assert.rejects(resultCandidateDesk('cancel', { enrollment: file, command: write(cancel) }), {
    message: 'Unexpected candidate job.',
  });
});

test('approve, issue and certify read the candidate and its document before sending the command', async () => {
  const file = enrollment({ supportedCommands: Object.values(actions) });
  // Only the document's size and digest are checked, not its media type.
  const pdf = Buffer.from('%PDF-1.7 results');
  const value = candidate({ artifacts: [artifact(pdf, 'application/pdf')] });
  const path = 'resources/result-candidates/' + value.candidateId;
  for (const [action, operation, kind, schema, idField] of [
    ['approve', 'ApproveCandidate', 'candidate-approvals', 'CandidateApprovalRecord', 'approvalId'],
    ['issue', 'IssuePreliminaryResults', 'preliminary-issues', 'PreliminaryIssueRecord', 'publicationId'],
    ['certify', 'CertifyFinalResults', 'final-certifications', 'FinalCertificationRecord', 'publicationId'],
  ]) {
    office.reset();
    office.reply(path, value);
    office.reply(path + '/document', pdf);
    const cmd = office.command(operation, {
      payload: { candidateId: value.candidateId, candidateDigest: value.candidateDigest },
    });
    office.accept(operation, kind);
    const receipt = (/** @type {object} */ fields = {}) =>
      wireSample(schema, {
        [idField]: cmd.targetId,
        candidateId: value.candidateId,
        candidateDigest: value.candidateDigest,
        ...fields,
      });
    const recorded = receipt();
    office.reply(`resources/${kind}/${cmd.targetId}`, recorded);
    assert.deepEqual(await resultCandidateDesk(action, { enrollment: file, command: write(cmd) }), recorded);
    assert.deepEqual(office.sent(), [
      'GET capabilities',
      'GET ' + path,
      'GET ' + path + '/document',
      'POST commands ' + operation,
      `GET resources/${kind}/${cmd.targetId}`,
    ]);
    for (const fields of [
      { [idField]: randomUUID() },
      { candidateId: randomUUID() },
      { candidateDigest: sha256('x') },
    ]) {
      office.reply(`resources/${kind}/${cmd.targetId}`, receipt(fields));
      await assert.rejects(resultCandidateDesk(action, { enrollment: file, command: write(cmd) }), {
        message: 'Unexpected result authority receipt.',
      });
    }
    // The command must name the reviewed candidate with exactly one document; nothing is sent otherwise.
    const twice = candidate({ artifacts: [artifact(pdf), artifact(pdf)] });
    office.reply('resources/result-candidates/' + twice.candidateId, twice);
    for (const payload of [
      { candidateId: value.candidateId, candidateDigest: sha256('another candidate') },
      { candidateId: twice.candidateId, candidateDigest: twice.candidateDigest },
    ]) {
      office.reset();
      office.reply(path, value);
      office.reply('resources/result-candidates/' + twice.candidateId, twice);
      const other = office.command(operation, { payload });
      await assert.rejects(resultCandidateDesk(action, { enrollment: file, command: write(other) }), {
        message: 'The command differs from the reviewed candidate.',
      });
      assert.deepEqual(office.sent(), ['GET capabilities', 'GET resources/result-candidates/' + payload.candidateId]);
    }
  }
});

test('post records the official posting and returns its notice', async () => {
  const file = enrollment({ supportedCommands: ['RecordOfficialPosting'] });
  const cmd = office.command('RecordOfficialPosting');
  const noticeId = randomUUID();
  const path = 'resources/notices/' + noticeId;
  office.accept('RecordOfficialPosting', 'notices', noticeId);
  const postingEntry = {
    recordedByPersonId: randomUUID(),
    appointmentId: randomUUID(),
    appointmentGeneration: '0',
    recordedAt: new Date().toISOString(),
    noticePolicyId: randomUUID(),
    policyDigest: sha256('policy'),
    deadlineAt: null,
  };
  const notice = (/** @type {object} */ fields = {}) =>
    wireSample('NoticeRecord', { ...cmd.payload.notice, noticeId, postingEntry, ...fields });
  const recorded = notice();
  office.reply(path, recorded);
  assert.deepEqual(await resultCandidateDesk('post', { enrollment: file, command: write(cmd) }), recorded);
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands RecordOfficialPosting', 'GET ' + path]);
  const { postingEntry: _entry, ...unposted } = recorded;
  for (const reply of [
    wireSample('NoticeRecord', unposted),
    notice({ publicationId: randomUUID() }),
    notice({ servedContentDigest: sha256('another edition') }),
  ]) {
    office.reply(path, reply);
    await assert.rejects(resultCandidateDesk('post', { enrollment: file, command: write(cmd) }), {
      message: 'Unexpected official posting receipt.',
    });
  }
});

test('input reads the candidate input revision named by the creation command without sending it', async () => {
  // Reading the input still needs an active enrollment that may create candidates.
  const file = enrollment({ supportedCommands: ['CreateResultCandidate'] });
  const cmd = office.command('CreateResultCandidate');
  const { scopeId, purpose, caseCoverageId } = cmd.payload;
  const path = `result-scopes/${scopeId}/candidate-input?purpose=${purpose}&caseCoverageId=${caseCoverageId}`;
  const revision = (/** @type {object} */ fields = {}) =>
    wireSample('CandidateInputRevision', { scopeId, purpose, caseCoverageId, ...fields });
  const input = revision();
  office.reply(path, input);
  assert.deepEqual(await resultCandidateDesk('input', { enrollment: file, command: write(cmd) }), input);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  for (const fields of [{ scopeId: randomUUID() }, { caseCoverageId: randomUUID() }, { purpose: 'FINAL_RESULTS' }]) {
    office.reply(path, revision(fields));
    await assert.rejects(resultCandidateDesk('input', { enrollment: file, command: write(cmd) }), {
      message: 'Unexpected candidate input.',
    });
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
const evidence = { supportedCommands: ['BeginBlobUpload', 'CompleteBlobUpload'] };
const enrollmentRefusal = { message: 'Expected a command and an evidence submission enrollment for the active meet.' };

test('attach uploads the certification statement under its evidence ID and the attested originals as octet streams', async () => {
  // The upload enrollment need not offer the certification itself.
  const file = enrollment(evidence);
  const scope = write(wireSample('Scope', { meetId: office.meetId }));
  const text = 'Signed verifier record';
  const original = office.file('original.pdf', text);
  for (const [operation, mediaType] of [
    ['IssuePreliminaryResults', 'application/vnd.saika.preliminary-result-authority+json'],
    ['CertifyFinalResults', 'application/vnd.saika.final-result-authority+json'],
  ]) {
    const cmd = office.command(operation);
    const { candidateId, candidateDigest, authorityEvidenceId } = cmd.payload;
    // The second verifier lists the original.
    const [attestation] = wireSample('ResultAuthorityStatement').verifierAttestations;
    const listed = { ...attestation, evidenceRefs: [{ kind: 'DOCUMENT', digest: sha256(text) }] };
    const statement = write(
      wireSample('ResultAuthorityStatement', {
        candidateId,
        candidateDigest,
        verifierAttestations: [attestation, listed],
      }),
    );
    const options = { enrollment: file, scope, command: write(cmd), statement };
    const bytes = readFileSync(statement);
    office.reset();
    assert.deepEqual(await resultCandidateDesk('attach', { ...options, file: statement }), {
      expectedDigest: sha256(bytes),
      expectedSize: String(bytes.length),
      authorityEvidenceId,
    });
    assert.deepEqual(office.sent(), ['GET capabilities', ...uploadRequests(authorityEvidenceId)]);
    assert.equal(office.uploads.get(authorityEvidenceId).mediaType, mediaType);
    // An original listed by a verifier keeps the evidence ID in the result but gets its own upload.
    office.reset();
    assert.deepEqual(await resultCandidateDesk('attach', { ...options, file: original }), {
      expectedDigest: sha256(text),
      expectedSize: String(text.length),
      authorityEvidenceId,
    });
    const [begin] = office.commands();
    assert.notEqual(begin.payload.uploadId, authorityEvidenceId);
    assert.equal(begin.payload.mediaType, 'application/octet-stream');
    assert.deepEqual(office.sent(), ['GET capabilities', ...uploadRequests(begin.payload.uploadId)]);
    office.reset();
    await assert.rejects(resultCandidateDesk('attach', { ...options, file: scope }), {
      message: 'The original is not listed in the authority statement.',
    });
    assert.deepEqual(office.sent(), ['GET capabilities']);
  }
});

test('attach checks the enrollment before the statement and the statement before the original', async () => {
  const scope = write(wireSample('Scope', { meetId: office.meetId }));
  const cmd = office.command('IssuePreliminaryResults');
  const { candidateId, candidateDigest } = cmd.payload;
  const statement = write(wireSample('ResultAuthorityStatement', { candidateId, candidateDigest }));
  const options = { scope, command: write(cmd), statement, file: missing() };
  const attach = (/** @type {Record<string, any>} */ caps, /** @type {object} */ fields = {}) =>
    resultCandidateDesk('attach', { ...options, enrollment: enrollment(caps), ...fields });
  const statementRefusal = { message: 'Expected a certification statement and command for the active meet.' };
  for (const [caps, fields] of [
    [{ ...evidence, mode: 'RECOVERY' }, {}],
    [{ supportedCommands: ['BeginBlobUpload', 'IssuePreliminaryResults'] }, {}],
    [evidence, { command: write(office.command('IssuePreliminaryResults', { workspaceId: randomUUID() })) }],
    [evidence, { scope: write(wireSample('Scope')) }],
    // The enrollment is judged before the statement is read or compared.
    [{ ...evidence, mode: 'REPLAY' }, { statement: missing() }],
    [{ ...evidence, mode: 'REPLAY' }, { command: write(office.command('ApproveCandidate')) }],
  ])
    await assert.rejects(attach(caps, fields), enrollmentRefusal);
  for (const fields of [
    { command: write(office.command('ApproveCandidate', { payload: { candidateId, candidateDigest } })) },
    { statement: write(wireSample('ResultAuthorityStatement', { candidateDigest })) },
    { statement: write(wireSample('ResultAuthorityStatement', { candidateId })) },
  ])
    await assert.rejects(attach(evidence, fields), statementRefusal);
  // The local files are read in order: command, scope, then (after the enrollment) the statement.
  const absent = missing();
  await assert.rejects(attach({ mode: 'RECOVERY' }, { command: absent, scope: missing() }), enoent(absent));
  await assert.rejects(attach({ mode: 'RECOVERY' }, { scope: absent, statement: missing() }), enoent(absent));
  await assert.rejects(
    attach(evidence, { statement: absent, command: write(office.command('CancelJob')) }),
    enoent(absent),
  );
  // The original is opened only after the statement is accepted.
  await assert.rejects(attach(evidence, { file: options.file }), enoent(options.file));
  office.reset();
  // The desk checks only CompleteBlobUpload: without BeginBlobUpload the upload reaches the Node, which refuses it.
  await assert.rejects(attach({ supportedCommands: ['CompleteBlobUpload'] }, { file: statement }), {
    message: 'Node declined the request (HTTP 503, CAPABILITY_UNAVAILABLE).',
  });
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands BeginBlobUpload']);
});

test('attach-posting uploads an original listed in the posting evidence', async () => {
  const text = 'Photograph of the posted board';
  const original = office.file('posting-photo.jpg', text);
  const digest = sha256(text);
  const cmd = office.command('RecordOfficialPosting', {
    payload: { notice: { fact: { evidenceRefs: [{ kind: 'NOTICE_PROOF', digest }] } } },
  });
  const options = { scope: write(wireSample('Scope', { meetId: office.meetId })), command: write(cmd), file: original };
  const attach = (/** @type {Record<string, any>} */ caps, /** @type {object} */ fields = {}) =>
    resultCandidateDesk('attach-posting', { ...options, enrollment: enrollment(caps), ...fields });
  assert.deepEqual(await attach(evidence), { expectedDigest: digest, expectedSize: String(text.length) });
  const [begin] = office.commands();
  assert.equal(begin.payload.mediaType, 'application/octet-stream');
  assert.deepEqual(office.sent(), ['GET capabilities', ...uploadRequests(begin.payload.uploadId)]);
  office.reset();
  await assert.rejects(attach(evidence, { file: options.scope }), {
    message: 'The original is not listed in the posting evidence.',
  });
  assert.deepEqual(office.sent(), ['GET capabilities']);
  const certification = write(office.command('CertifyFinalResults'));
  await assert.rejects(attach(evidence, { command: certification }), {
    message: 'Select the posting command for this original.',
  });
  // The enrollment is judged before the operation.
  for (const caps of [{ ...evidence, mode: 'RECOVERY' }, { supportedCommands: ['BeginBlobUpload'] }])
    await assert.rejects(attach(caps, { command: certification }), enrollmentRefusal);
  await assert.rejects(
    attach(evidence, { scope: write(wireSample('Scope')), command: certification }),
    enrollmentRefusal,
  );
  // As for attach, an enrollment without BeginBlobUpload passes the desk and the Node refuses the upload.
  office.reset();
  await assert.rejects(attach({ supportedCommands: ['CompleteBlobUpload'] }), {
    message: 'Node declined the request (HTTP 503, CAPABILITY_UNAVAILABLE).',
  });
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands BeginBlobUpload']);
});
