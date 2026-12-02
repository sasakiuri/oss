// SPDX-License-Identifier: MIT
import { constants } from 'node:fs';
import { copyFile, link, mkdtemp, open, rm } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { authorityPayloadDigest } from './procedure-validation.mjs';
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
  async function candidate(id) {
    const value = validateRecord('ResultCandidate', await client.exchange('resources/result-candidates/' + id));
    const { candidateDigest, ...fields } = value;
    if (
      value.candidateId !== id ||
      value.workspaceId !== client.workspaceId ||
      authorityPayloadDigest(fields) !== candidateDigest
    )
      throw new Error('The frozen candidate identity or digest differs.');
    return value;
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
  if (action === 'export') {
    const id = validateRecord('Id', options.candidate),
      result = await candidate(id);
    const [artifact] = result.artifacts;
    if (result.artifacts.length !== 1 || artifact.mediaType !== 'text/html; charset=utf-8')
      throw new Error('Unsupported candidate document.');
    const output = resolve(options.output),
      temp = await mkdtemp(join(dirname(output), '.saika-candidate-')),
      filename = join(temp, 'document');
    try {
      const file = await open(filename, 'wx', 0o600);
      try {
        await client.exchange('resources/result-candidates/' + id + '/document', {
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
    return { candidateId: id, plannedPublicationId: result.plannedPublicationId, artifact };
  }
  const cmd = readCommand(await readLocalRecord(options.command));
  if (
    caps.mode !== 'ACTIVE' ||
    cmd.workspaceId !== client.workspaceId ||
    cmd.operation !== (action === 'cancel' ? 'CancelJob' : 'CreateResultCandidate') ||
    !caps.supportedCommands.includes(cmd.operation)
  )
    throw new Error('This enrollment cannot perform the requested candidate operation.');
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
        ['enrollment', 'command', 'job', 'candidate', 'output'].map((k) => [k, { type: 'string' }]),
      ),
    });
    const [action] = positionals;
    const fields = {
      input: ['command'],
      create: ['command'],
      review: ['job'],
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
        'Use --enrollment FILE with input/create/cancel --command FILE, review --job ID, or export --candidate ID --output FILE.',
      );
    console.log(JSON.stringify(await resultCandidateDesk(action, values), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
