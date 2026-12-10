// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, mkdtemp, open, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { measureOriginal, uploadOriginal } from './office-upload.mjs';
import { authorityPayloadDigest, resultIssueFormats } from './procedure-validation.mjs';
import { readCommand, validateRecord } from './wire.mjs';

export async function readOfficeCandidate(client, id, published = false) {
  const value = validateRecord(
    'ResultCandidate',
    await client.exchange(published ? 'publications/' + id + '/content' : 'resources/result-candidates/' + id),
  );
  const { candidateDigest, ...fields } = value;
  if (
    (published ? value.plannedPublicationId : value.candidateId) !== id ||
    value.workspaceId !== client.workspaceId ||
    authorityPayloadDigest(fields) !== candidateDigest
  )
    throw new Error('The frozen candidate identity or digest differs.');
  return value;
}

export async function resultCandidateDesk(action, options) {
  const client = await openOfficeClient(options.enrollment);
  const caps = await checkEnrollment(client);
  async function review(id) {
    const progress = validateRecord(
      'CandidateJobProgress',
      await client.exchange('resources/jobs/' + id + '/progress'),
    );
    if (progress.job.jobId !== id) throw new Error('Unexpected candidate job.');
    return progress;
  }
  if (action === 'queue') {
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
  }
  if (action === 'review') {
    const progress = await review(validateRecord('Id', options.job));
    if (!progress.job.resultRef) return progress;
    if (progress.job.resultRef.kind !== 'result-candidates' || progress.job.resultRef.id !== progress.candidateId)
      throw new Error('Unexpected candidate job result.');
    const result = await readOfficeCandidate(client, progress.candidateId);
    if (
      result.plannedPublicationId !== progress.plannedPublicationId ||
      result.result.plannedEdition !== progress.plannedEdition ||
      result.result.sourceCutDigest !== progress.job.inputDigest
    )
      throw new Error('The candidate differs from its reservation.');
    return { ...progress, candidate: result };
  }
  if (action === 'inspect') return readOfficeCandidate(client, validateRecord('Id', options.candidate));
  if (action === 'export' || action === 'published-export') {
    const published = action === 'published-export';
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
  const cmd = readCommand(await readLocalRecord(options.command));
  const format = resultIssueFormats[cmd.operation];
  if (action === 'attach' || action === 'attach-posting') {
    const scope = validateRecord('Scope', parseWireJson(await readLocalRecord(options.scope)));
    if (
      caps.mode !== 'ACTIVE' ||
      !caps.supportedCommands.includes('CompleteBlobUpload') ||
      cmd.workspaceId !== client.workspaceId ||
      scope.meetId !== client.meetId
    )
      throw new Error('Expected a command and an evidence submission enrollment for the active meet.');
    let statementDigest, refs;
    if (action === 'attach-posting') {
      if (cmd.operation !== 'RecordOfficialPosting') throw new Error('Select the posting command for this original.');
      refs = cmd.payload.notice.fact.evidenceRefs;
    } else {
      const bytes = await readLocalRecord(options.statement);
      const statement = validateRecord('ResultAuthorityStatement', parseWireJson(bytes));
      if (
        !format ||
        statement.candidateId !== cmd.payload.candidateId ||
        statement.candidateDigest !== cmd.payload.candidateDigest
      )
        throw new Error('Expected a certification statement and command for the active meet.');
      statementDigest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
      refs = statement.verifierAttestations.flatMap((a) => a.evidenceRefs);
    }
    const file = await open(options.file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const source = await measureOriginal(file);
      const isStatement = statementDigest === source.expectedDigest;
      if (!isStatement && !refs.some((r) => r.digest === source.expectedDigest))
        throw new Error(
          action === 'attach'
            ? 'The original is not listed in the authority statement.'
            : 'The original is not listed in the posting evidence.',
        );
      await uploadOriginal(
        client,
        file,
        source,
        cmd,
        scope,
        isStatement ? format.mediaType : 'application/octet-stream',
        cmd.commandId + '/' + source.expectedDigest,
        isStatement ? cmd.payload.authorityEvidenceId : undefined,
      );
      return action === 'attach' ? { ...source, authorityEvidenceId: cmd.payload.authorityEvidenceId } : source;
    } finally {
      await file.close();
    }
  }
  if (
    caps.mode !== 'ACTIVE' ||
    cmd.workspaceId !== client.workspaceId ||
    cmd.operation !==
      {
        cancel: 'CancelJob',
        approve: 'ApproveCandidate',
        certify: 'CertifyFinalResults',
        issue: 'IssuePreliminaryResults',
        post: 'RecordOfficialPosting',
        input: 'CreateResultCandidate',
        create: 'CreateResultCandidate',
      }[action] ||
    !caps.supportedCommands.includes(cmd.operation)
  )
    throw new Error('This enrollment cannot perform the requested candidate operation.');
  if (action === 'post') {
    const id = await client.command(cmd, 'notices');
    const record = validateRecord('NoticeRecord', await client.exchange('resources/notices/' + id));
    if (
      !record.postingEntry ||
      record.publicationId !== cmd.payload.notice.publicationId ||
      record.servedContentDigest !== cmd.payload.notice.servedContentDigest
    )
      throw new Error('Unexpected official posting receipt.');
    return record;
  }
  if (['approve', 'issue', 'certify'].includes(action)) {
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
    const approving = action === 'approve';
    const { kind, schema } = approving ? { kind: 'candidate-approvals', schema: 'CandidateApprovalRecord' } : format;
    const id = await client.command(cmd, kind, cmd.targetId);
    const receipt = validateRecord(schema, await client.exchange('resources/' + kind + '/' + id));
    if (
      receipt.candidateDigest !== value.candidateDigest ||
      receipt.candidateId !== value.candidateId ||
      (approving ? receipt.approvalId : receipt.publicationId) !== id
    )
      throw new Error('Unexpected result authority receipt.');
    return receipt;
  }
  if (action === 'input') {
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
  }
  if (!['create', 'cancel'].includes(action)) throw new Error('Unknown candidate operation.');
  const id = await client.command(cmd, 'jobs', action === 'cancel' ? cmd.payload.jobId : undefined);
  const result = await review(id);
  if (
    action === 'create' &&
    (result.job.commandId !== cmd.commandId ||
      result.candidateId !== cmd.targetId ||
      result.plannedPublicationId !== cmd.payload.plannedPublicationId)
  )
    throw new Error('Unexpected candidate reservation.');
  return result;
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        [
          'enrollment',
          'command',
          'job',
          'candidate',
          'publication',
          'output',
          'statement',
          'scope',
          'file',
          'format',
        ].map((k) => [k, { type: 'string' }]),
      ),
    });
    const [action] = positionals;
    const fields = {
      attach: ['scope', 'command', 'statement', 'file'],
      'attach-posting': ['scope', 'command', 'file'],
      inspect: ['candidate'],
      approve: ['command'],
      certify: ['command'],
      issue: ['command'],
      post: ['command'],
      'published-export': ['publication', 'output'],
      input: ['command'],
      create: ['command'],
      review: ['job'],
      queue: ['job'],
      cancel: ['command'],
      export: ['candidate', 'output'],
    }[action];
    const queueFormat = action === 'queue' && values.format !== undefined;
    if (
      (queueFormat && !['text', 'json'].includes(values.format)) ||
      positionals.length !== 1 ||
      !Array.isArray(fields) ||
      !values.enrollment ||
      fields.some((k) => !values[k]) ||
      Object.keys(values).length !== fields.length + 1 + Number(queueFormat)
    )
      throw new Error(
        'Use --enrollment FILE with input/create/cancel/approve/issue/post/certify --command FILE, review --job ID, queue --job ID [--format text|json], inspect --candidate ID, export --candidate ID --output FILE published-export --publication ID --output FILE, attach-posting --scope FILE --command FILE --file ORIGINAL, or attach --scope FILE --command FILE --statement FILE --file ORIGINAL.',
      );
    const result = await resultCandidateDesk(action, values);
    console.log(queueFormat && values.format === 'text' ? queueText(result) : JSON.stringify(result, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
