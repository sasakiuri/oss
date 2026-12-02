// SPDX-License-Identifier: MIT
import { createHash } from 'node:crypto';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { measureOriginal, uploadOriginal } from './office-upload.mjs';
import { constants } from 'node:fs';
import { copyFile, link, mkdtemp, open, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { authorityPayloadDigest, resultIssueFormats } from './procedure-validation.mjs';
import { readCommand, validateRecord } from './wire.mjs';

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
  async function candidate(id, published = false) {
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
    const result = await candidate(progress.candidateId);
    if (
      result.plannedPublicationId !== progress.plannedPublicationId ||
      result.result.plannedEdition !== progress.plannedEdition ||
      result.result.sourceCutDigest !== progress.job.inputDigest
    )
      throw new Error('The candidate differs from its reservation.');
    return { ...progress, candidate: result };
  }
  if (action === 'inspect') return candidate(validateRecord('Id', options.candidate));
  if (action === 'export' || action === 'published-export') {
    const published = action === 'published-export';
    const id = validateRecord('Id', published ? options.publication : options.candidate),
      result = await candidate(id, published);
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
  if (action === 'attach') {
    const statementBytes = await readLocalRecord(options.statement);
    const statement = validateRecord('ResultAuthorityStatement', parseWireJson(statementBytes));
    const scope = validateRecord('Scope', parseWireJson(await readLocalRecord(options.scope)));
    if (
      caps.mode !== 'ACTIVE' ||
      !caps.supportedCommands.includes('CompleteBlobUpload') ||
      cmd.workspaceId !== client.workspaceId ||
      !format ||
      scope.meetId !== client.meetId ||
      statement.candidateId !== cmd.payload.candidateId ||
      statement.candidateDigest !== cmd.payload.candidateDigest
    )
      throw new Error('Expected a certification statement and command for the active meet.');
    const file = await open(options.file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const source = await measureOriginal(file);
      const isStatement =
        'sha256:' + createHash('sha256').update(statementBytes).digest('hex') === source.expectedDigest;
      if (
        !isStatement &&
        !statement.verifierAttestations.some((a) => a.evidenceRefs.some((r) => r.digest === source.expectedDigest))
      )
        throw new Error('The original is not listed in the authority statement.');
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
      return { ...source, authorityEvidenceId: cmd.payload.authorityEvidenceId };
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
        input: 'CreateResultCandidate',
        create: 'CreateResultCandidate',
      }[action] ||
    !caps.supportedCommands.includes(cmd.operation)
  )
    throw new Error('This enrollment cannot perform the requested candidate operation.');
  if (['approve', 'issue', 'certify'].includes(action)) {
    const value = await candidate(cmd.payload.candidateId);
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

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        ['enrollment', 'command', 'job', 'candidate', 'publication', 'output', 'statement', 'scope', 'file'].map(
          (k) => [k, { type: 'string' }],
        ),
      ),
    });
    const [action] = positionals;
    const fields = {
      attach: ['scope', 'command', 'statement', 'file'],
      inspect: ['candidate'],
      approve: ['command'],
      certify: ['command'],
      issue: ['command'],
      'published-export': ['publication', 'output'],
      input: ['command'],
      create: ['command'],
      review: ['job'],
      queue: ['job'],
      cancel: ['command'],
      export: ['candidate', 'output'],
    }[action];
    if (
      positionals.length !== 1 ||
      !Array.isArray(fields) ||
      !values.enrollment ||
      fields.some((k) => !values[k]) ||
      Object.keys(values).length !== fields.length + 1
    )
      throw new Error(
        'Use --enrollment FILE with input/create/cancel/approve/issue/certify --command FILE, review/queue --job ID, inspect --candidate ID, export --candidate ID --output FILE published-export --publication ID --output FILE, or attach --scope FILE --command FILE --statement FILE --file ORIGINAL.',
      );
    console.log(JSON.stringify(await resultCandidateDesk(action, values), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
