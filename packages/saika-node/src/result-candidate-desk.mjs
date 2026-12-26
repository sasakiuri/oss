// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, mkdtemp, open, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readAction, runCli } from './app/cli.mjs';
import {
  checkEnrollment,
  openOfficeClient,
  readLocalRecord,
  readReviewedCommand,
  reviewedFor,
} from './client/office-client.mjs';
import { attachOriginal } from './client/office-upload.mjs';
import { readOfficeCandidate } from './client/publication-checks.mjs';
import { resultIssueFormats } from './procedure-validation.mjs';
import { validateRecord } from './wire.mjs';

/**
 * @typedef {object} Desk An opened office client and its checked capabilities.
 * @property {Awaited<ReturnType<typeof openOfficeClient>>} client
 * @property {any} caps
 */

/** The progress of candidate job `id`. */
async function jobProgress({ client }, id) {
  const progress = validateRecord('CandidateJobProgress', await client.exchange('resources/jobs/' + id + '/progress'));
  if (progress.job.jobId !== id) throw new Error('Unexpected candidate job.');
  return progress;
}

/** Writes the single HTML document of a candidate or published edition to a new file `options.output`. */
async function exportDocument({ client }, options, published) {
  const id = validateRecord('Id', published ? options.publication : options.candidate),
    result = await readOfficeCandidate(client, id, published);
  const [artifact] = result.artifacts;
  if (result.artifacts.length !== 1 || artifact.mediaType !== 'text/html; charset=utf-8')
    throw new Error('Unsupported candidate document.');
  const output = resolve(options.output),
    temp = await mkdtemp(join(dirname(output), '.saika-candidate-')),
    filename = join(temp, 'document');
  try {
    const file = await open(filename, 'wx', 0o600);
    try {
      await client.exchange((published ? 'publications/' : 'resources/result-candidates/') + id + '/document', {
        content: 'document',
        expectedDigest: artifact.digest,
        expectedSize: artifact.sizeBytes,
        writeChunk: (bytes) => file.writeFile(bytes),
      });
      await file.sync();
    } finally {
      await file.close();
    }
    try {
      await link(filename, output);
    } catch (error) {
      if (!['ENOTSUP', 'EOPNOTSUPP', 'ENOSYS', 'EPERM'].includes(error.code)) throw error;
      await copyFile(filename, output, constants.COPYFILE_EXCL);
    }
  } finally {
    await rm(temp, { recursive: true, force: true });
  }
  return { candidateId: result.candidateId, plannedPublicationId: result.plannedPublicationId, artifact };
}

/**
 * @typedef {import('./client/office-client.mjs').Command} Command
 * @typedef {Extract<Command, {operation:keyof typeof resultIssueFormats}>} IssueCommand
 */
/**
 * @param {Command} cmd
 * @returns {cmd is IssueCommand}
 */
function isIssueCommand(cmd) {
  return Object.hasOwn(resultIssueFormats, cmd.operation);
}

/**
 * Uploads an original of a result command: for `attach`, the certification statement and the originals its
 * verifiers attest; for `attach-posting`, an original of the posting evidence.
 */
async function attachEvidence({ client, caps }, options, action) {
  const cmd = await readReviewedCommand(options.command);
  const scope = validateRecord('Scope', parseWireJson(await readLocalRecord(options.scope)));
  if (
    caps.mode !== 'ACTIVE' ||
    !['BeginBlobUpload', 'CompleteBlobUpload'].every((op) => caps.supportedCommands.includes(op)) ||
    cmd.workspaceId !== client.workspaceId ||
    scope.meetId !== client.meetId
  )
    throw new Error('Expected a command and an evidence submission enrollment for the active meet.');
  /** @type {{digest:string,authorityEvidenceId:string,mediaType:string}|undefined} */
  let certificate;
  let refs;
  if (action === 'attach-posting') {
    if (cmd.operation !== 'RecordOfficialPosting') throw new Error('Select the posting command for this original.');
    refs = cmd.payload.notice.fact.evidenceRefs;
  } else {
    const bytes = await readLocalRecord(options.statement);
    const statement = validateRecord('ResultAuthorityStatement', parseWireJson(bytes));
    if (
      !isIssueCommand(cmd) ||
      statement.candidateId !== cmd.payload.candidateId ||
      statement.candidateDigest !== cmd.payload.candidateDigest
    )
      throw new Error('Expected a certification statement and command for the active meet.');
    certificate = {
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
      authorityEvidenceId: cmd.payload.authorityEvidenceId,
      mediaType: resultIssueFormats[cmd.operation].mediaType,
    };
    refs = statement.verifierAttestations.flatMap((a) => a.evidenceRefs);
  }
  return attachOriginal(client, options.file, cmd, scope, (source) => {
    const isStatement = certificate && certificate.digest === source.expectedDigest;
    if (!isStatement && !refs.some((r) => r.digest === source.expectedDigest))
      throw new Error(
        action === 'attach'
          ? 'The original is not listed in the authority statement.'
          : 'The original is not listed in the posting evidence.',
      );
    return {
      mediaType: isStatement ? certificate.mediaType : 'application/octet-stream',
      uploadId: isStatement ? certificate.authorityEvidenceId : undefined,
      result: certificate ? { ...source, authorityEvidenceId: certificate.authorityEvidenceId } : source,
    };
  });
}

const commandRefusal = 'This enrollment cannot perform the requested candidate operation.';

/**
 * An action that sends a reviewed command of `operation` from an active enrollment that is offered it.
 * @template {import('./client/office-client.mjs').Command['operation']} O
 * @param {O} operation
 * @param {(desk: Desk, cmd: Extract<import('./client/office-client.mjs').Command, { operation: O }>) => Promise<any>} send
 */
function candidateCommand(operation, send) {
  return {
    options: ['enrollment', 'command'],
    /** @param {Desk} desk */
    async run(desk, options) {
      const { client, caps } = desk;
      const cmd = await readReviewedCommand(options.command);
      if (
        caps.mode !== 'ACTIVE' ||
        !reviewedFor(client, cmd, [operation]) ||
        !caps.supportedCommands.includes(cmd.operation)
      )
        throw new Error(commandRefusal);
      return send(desk, cmd);
    },
  };
}

/**
 * Sends an approval or an issue of the reviewed candidate, after reading its document, and checks the receipt.
 * @param {Desk} desk
 * @param {IssueCommand | Extract<Command,{operation:'ApproveCandidate'}>} cmd
 */
async function recordAuthority({ client }, cmd) {
  const value = await readOfficeCandidate(client, cmd.payload.candidateId);
  if (value.candidateDigest !== cmd.payload.candidateDigest || value.artifacts.length !== 1)
    throw new Error('The command differs from the reviewed candidate.');
  const [artifact] = value.artifacts;
  await client.exchange('resources/result-candidates/' + value.candidateId + '/document', {
    content: 'document',
    expectedDigest: artifact.digest,
    expectedSize: artifact.sizeBytes,
    writeChunk: () => {},
  });
  const { kind, schema } =
    cmd.operation === 'ApproveCandidate'
      ? /** @type {const} */ ({ kind: 'candidate-approvals', schema: 'CandidateApprovalRecord' })
      : resultIssueFormats[cmd.operation];
  const id = await client.command(cmd, kind, cmd.targetId);
  const receipt = validateRecord(schema, await client.exchange('resources/' + kind + '/' + id));
  if (
    receipt.candidateDigest !== value.candidateDigest ||
    receipt.candidateId !== value.candidateId ||
    ('approvalId' in receipt ? receipt.approvalId : receipt.publicationId) !== id
  )
    throw new Error('Unexpected result authority receipt.');
  return receipt;
}

/** Sends a job command and returns the progress of the job it names. */
async function sendJob(desk, cmd, jobId) {
  return jobProgress(desk, await desk.client.command(cmd, 'jobs', jobId));
}

/** @type {Record<string, { options: string[], run: (desk: Desk, options: any) => Promise<any> }>} */
const actions = {
  attach: {
    options: ['enrollment', 'scope', 'command', 'statement', 'file'],
    run: (desk, options) => attachEvidence(desk, options, 'attach'),
  },
  'attach-posting': {
    options: ['enrollment', 'scope', 'command', 'file'],
    run: (desk, options) => attachEvidence(desk, options, 'attach-posting'),
  },
  inspect: {
    options: ['enrollment', 'candidate'],
    run: ({ client }, options) => readOfficeCandidate(client, validateRecord('Id', options.candidate)),
  },
  approve: candidateCommand('ApproveCandidate', recordAuthority),
  certify: candidateCommand('CertifyFinalResults', recordAuthority),
  issue: candidateCommand('IssuePreliminaryResults', recordAuthority),
  post: candidateCommand('RecordOfficialPosting', async ({ client }, cmd) => {
    const id = await client.command(cmd, 'notices');
    const record = validateRecord('NoticeRecord', await client.exchange('resources/notices/' + id));
    if (
      // Only the notice of an official publication has a posting entry.
      !(/** @type {any} */ (record).postingEntry) ||
      record.publicationId !== cmd.payload.notice.publicationId ||
      record.servedContentDigest !== cmd.payload.notice.servedContentDigest
    )
      throw new Error('Unexpected official posting receipt.');
    return record;
  }),
  'published-export': {
    options: ['enrollment', 'publication', 'output'],
    run: (desk, options) => exportDocument(desk, options, true),
  },
  // The input revision a creation command would use; the command is not sent.
  input: candidateCommand('CreateResultCandidate', async ({ client }, cmd) => {
    const { scopeId, purpose, caseCoverageId } = cmd.payload;
    const input = validateRecord(
      'CandidateInputRevision',
      await client.exchange(
        'result-scopes/' + scopeId + '/candidate-input?' + new URLSearchParams({ purpose, caseCoverageId }),
      ),
    );
    if (input.scopeId !== scopeId || input.caseCoverageId !== caseCoverageId || input.purpose !== purpose)
      throw new Error('Unexpected candidate input.');
    return input;
  }),
  create: candidateCommand('CreateResultCandidate', async (desk, cmd) => {
    const result = await sendJob(desk, cmd, undefined);
    if (
      result.job.commandId !== cmd.commandId ||
      result.candidateId !== cmd.targetId ||
      result.plannedPublicationId !== cmd.payload.plannedPublicationId
    )
      throw new Error('Unexpected candidate reservation.');
    return result;
  }),
  review: {
    options: ['enrollment', 'job'],
    async run(desk, options) {
      const progress = await jobProgress(desk, validateRecord('Id', options.job));
      if (!progress.job.resultRef) return progress;
      if (progress.job.resultRef.kind !== 'result-candidates' || progress.job.resultRef.id !== progress.candidateId)
        throw new Error('Unexpected candidate job result.');
      const result = await readOfficeCandidate(desk.client, progress.candidateId);
      if (
        result.plannedPublicationId !== progress.plannedPublicationId ||
        result.result.plannedEdition !== progress.plannedEdition ||
        result.result.sourceCutDigest !== progress.job.inputDigest
      )
        throw new Error('The candidate differs from its reservation.');
      return { ...progress, candidate: result };
    },
  },
  queue: {
    options: ['enrollment', 'job', 'format?'],
    async run({ client, caps }, options) {
      const id = validateRecord('Id', options.job);
      const queue = validateRecord('CandidateQueueReview', await client.exchange('resources/jobs/' + id + '/queue'));
      if (queue.progress.job.jobId !== id) throw new Error('Unexpected candidate queue reservation.');
      const actions = [];
      if (caps.mode === 'ACTIVE' && ['RUNNING', 'QUEUED'].includes(queue.progress.job.state)) {
        if (queue.predecessor?.access === 'ASSIGNED') actions.push('REVIEW_EARLIER_JOB_BEFORE_CANCELLING');
        if (queue.predecessor?.access === 'OTHER_ASSIGNMENT') actions.push('REFER_TO_RECORDS_OFFICE');
        actions.push('CANCEL_THIS_JOB_AT_RECORDED_REVISION');
      }
      return { ...queue, actions };
    },
  },
  cancel: candidateCommand('CancelJob', (desk, cmd) => sendJob(desk, cmd, cmd.payload.jobId)),
  export: {
    options: ['enrollment', 'candidate', 'output'],
    run: (desk, options) => exportDocument(desk, options, false),
  },
};

/** Called directly with an action the command line refuses: the command file is read and refused. */
const otherAction = {
  async run(_desk, options) {
    await readReviewedCommand(options.command);
    throw new Error(commandRefusal);
  },
};

export async function resultCandidateDesk(action, options) {
  const client = await openOfficeClient(options.enrollment);
  const caps = await checkEnrollment(client);
  return (Object.hasOwn(actions, action) ? actions[action] : otherAction).run({ client, caps }, options);
}

function queueText({ progress, requestedByPersonId, predecessor, actions }) {
  const { job, jobRevision } = progress;
  const lines = [
    `Reservation ${job.jobId} · ${job.state} · revision ${jobRevision}`,
    `Assigned to ${requestedByPersonId ?? 'Records office'}`,
  ];
  if (predecessor?.access === 'OTHER_ASSIGNMENT') {
    lines.push('Earlier reservation belongs to another assignment. Refer the wait to the records office.');
  } else if (predecessor?.access === 'ASSIGNED') {
    lines.push(
      `Earlier reservation ${predecessor.jobId} · recorded ${predecessor.recordedState} · revision ${predecessor.jobRevision}`,
      `Assigned to ${predecessor.requestedByPersonId ?? 'Records office'} · saved parts ${predecessor.persistedParts}`,
    );
    if (predecessor.recordedState === 'RUNNING')
      lines.push('Current activity is unknown. Check the saved part count and revision again before intervening.');
    if (actions.includes('REVIEW_EARLIER_JOB_BEFORE_CANCELLING'))
      lines.push(
        'To isolate a stalled job, verify its ID, revision and saved parts. Submit CancelJob for that earlier reservation with the checked revision and a reason.',
      );
  }
  if (actions.includes('CANCEL_THIS_JOB_AT_RECORDED_REVISION'))
    lines.push(
      `To withdraw only this reservation, submit CancelJob for ${job.jobId} at revision ${jobRevision}. Use cancel --enrollment FILE --command FILE.`,
    );
  return lines.join('\n');
}

const usage =
  'Use --enrollment FILE with input/create/cancel/approve/issue/post/certify --command FILE, review --job ID, queue --job ID [--format text|json], inspect --candidate ID, export --candidate ID --output FILE, published-export --publication ID --output FILE, attach-posting --scope FILE --command FILE --file ORIGINAL, or attach --scope FILE --command FILE --statement FILE --file ORIGINAL.';

runCli(import.meta.main, async () => {
  const { action, values } = readAction(
    Object.fromEntries(Object.entries(actions).map(([name, { options }]) => [name, options])),
    usage,
  );
  if (values.format !== undefined && !['text', 'json'].includes(values.format)) throw new Error(usage);
  const result = await resultCandidateDesk(action, values);
  console.log(values.format === 'text' ? queueText(result) : JSON.stringify(result, null, 2));
});
