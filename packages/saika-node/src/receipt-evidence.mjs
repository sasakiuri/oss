// SPDX-License-Identifier: MIT
import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import { checkEnrollment, officeBlobLimit, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { readCommand, resourceRef, validateRecord } from './wire.mjs';

async function measure(file) {
  const stat = await file.stat();
  if (!stat.isFile() || stat.size > officeBlobLimit)
    throw new Error('Expected a regular source file of at most 512 MiB.');
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of file.createReadStream({ autoClose: false, start: 0 })) {
    size += chunk.length;
    if (size > stat.size) throw new Error('The original changed during reading.');
    hash.update(chunk);
  }
  if (size !== stat.size) throw new Error('The original changed during reading.');
  return { expectedDigest: 'sha256:' + hash.digest('hex'), expectedSize: String(size) };
}

// Allocate reproducible UUIDv8 identifiers for the preparatory steps of one signed-in clerk's command.
function stepId(id, step) {
  const bytes = createHash('sha256')
    .update('saika.receipt-evidence/' + id + '/' + step)
    .digest();
  bytes[6] = (bytes[6] & 15) | 128;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = bytes.toString('hex', 0, 16);
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

function verifyDocument(submitter, caseId, digest) {
  return submitter.exchange('blobs/' + digest + '/cases/' + caseId, { content: 'digest', expectedDigest: digest });
}

async function preserve(submitter, file, source, submission, scope) {
  const { expectedDigest, expectedSize } = source;
  try {
    await verifyDocument(submitter, submission.payload.caseId, expectedDigest);
    return;
  } catch (error) {
    if (error.status !== 404 || error.code !== 'NOT_FOUND') throw error;
  }
  const uploadId = stepId(submission.commandId, 'upload');
  const upload = async (operation, payload) =>
    submitter.command(
      {
        schemaVersion: '3.0',
        workspaceId: submission.workspaceId,
        operation,
        commandId: stepId(submission.commandId, operation),
        targetId: uploadId,
        expiresAt: submission.expiresAt,
        payload: { uploadId, ...source, ...payload },
      },
      'blob-uploads',
      uploadId,
    );
  await upload('BeginBlobUpload', { scope, mediaType: 'application/octet-stream' });
  const get = () => submitter.exchange('resources/blob-uploads/' + uploadId);
  const check = (value) => {
    const session = validateRecord('BlobUploadSession', value);
    if (
      session.uploadId !== uploadId ||
      session.expectedDigest !== expectedDigest ||
      session.expectedSize !== expectedSize ||
      Number(session.acceptedOffset) > Number(expectedSize) ||
      !['OPEN', 'VERIFIED'].includes(session.state) ||
      (session.state === 'VERIFIED' && session.acceptedOffset !== expectedSize)
    )
      throw new Error('The original cannot resume from this upload session.');
    return session;
  };
  let session = check(await get());
  while (Number(session.acceptedOffset) < Number(expectedSize)) {
    const start = Number(session.acceptedOffset);
    const length = Math.min(session.maximumChunkBytes, Number(expectedSize) - start);
    const bytes = Buffer.alloc(length);
    let offset = 0;
    while (offset < length) {
      const { bytesRead } = await file.read(bytes, offset, length - offset, start + offset);
      if (!bytesRead) throw new Error('The original changed during upload.');
      offset += bytesRead;
    }
    session = check(
      await submitter.exchange('blob-uploads/' + uploadId + '/content', {
        method: 'PUT',
        body: bytes,
        headers: {
          'content-type': 'application/octet-stream',
          'content-range': `bytes ${start}-${start + length - 1}/${expectedSize}`,
        },
      }),
    );
    if (Number(session.acceptedOffset) < start + length) throw new Error('The Node did not confirm the byte range.');
  }
  if (session.state !== 'VERIFIED') {
    await upload('CompleteBlobUpload', {});
    if (check(await get()).state !== 'VERIFIED') throw new Error('Original verification is incomplete.');
  }
}

function documentRef(operation, payload) {
  if (operation === 'RecordExternalDecisionEvidence') return validateRecord('Digest', payload.documentDigest);
  const references = payload.evidenceRefs;
  if (
    payload.submissionKind !== 'EVIDENCE' ||
    !Array.isArray(references) ||
    references.length !== 1 ||
    validateRecord('EvidenceRef', references[0]).kind !== 'DOCUMENT'
  )
    throw new Error('Supply one original document for this party evidence submission.');
  return references[0].digest;
}

async function inspectHold(options) {
  if (!options.custodian || !options.case || !options.hold || !options.upload)
    throw new Error('Use inspect-hold with --custodian, --case, --hold and --upload.');
  const caseId = validateRecord('Id', options.case);
  const holdId = validateRecord('Id', options.hold);
  const uploadId = validateRecord('Id', options.upload);
  const custodian = await openOfficeClient(options.custodian);
  await checkEnrollment(custodian);
  const path = 'resources/evidence-holds/' + holdId;
  const hold = validateRecord('EvidenceHoldRecord', await custodian.exchange(path));
  if (
    hold.caseId !== caseId ||
    hold.holdId !== holdId ||
    hold.state !== 'ACTIVE' ||
    !hold.evidenceIds.includes(uploadId)
  )
    throw new Error('The upload is not under this active hold for the selected case.');
  const report = await custodian.exchange(path + '/uploads/' + uploadId + '/received', { content: 'held' });
  return { caseId, holdId, uploadId, ...report };
}

export async function receiptEvidence(action, options) {
  if (action === 'inspect-hold') return inspectHold(options);
  if (!['submit', 'compare'].includes(action) || !options.clerk || !options.submitter || !options.file)
    throw new Error('Use submit or compare with --clerk, --submitter and --file.');
  if (action === 'submit' && (!options.command || options.case || options.entry))
    throw new Error('Submit requires the reviewed --command file.');
  if (action === 'compare' && (!options.case || !options.entry || options.command))
    throw new Error('Compare requires the recorded --case and --entry IDs.');
  const [clerk, submitter] = await Promise.all([openOfficeClient(options.clerk), openOfficeClient(options.submitter)]);
  for (const field of ['origin', 'workspaceId', 'meetId', 'principalId', 'serverPublicKeySha256']) {
    if (clerk[field] !== submitter[field])
      throw new Error('Both grants must belong to the same Node, workspace, meet and person.');
  }
  const submission = action === 'submit' ? readCommand(await readLocalRecord(options.command)) : null;
  const caseId = validateRecord('Id', submission?.payload.caseId ?? options.case);
  if (
    submission &&
    (!['RecordPartySubmission', 'RecordExternalDecisionEvidence'].includes(submission.operation) ||
      submission.workspaceId !== clerk.workspaceId ||
      submission.targetId !== caseId)
  )
    throw new Error('The submission must address the enrolled case and workspace.');
  for (const [reader, required] of [
    [clerk, submission ? [submission.operation] : []],
    [submitter, ['BeginBlobUpload', 'CompleteBlobUpload']],
  ]) {
    const caps = await checkEnrollment(reader);
    if (
      action === 'submit' &&
      (caps.mode !== 'ACTIVE' || !required.every((op) => caps.supportedCommands?.includes(op)))
    )
      throw new Error('The Node has not granted the required commands.');
  }
  const receipt = validateRecord(
    'ProcedureCase',
    readClerkAttribution(await clerk.exchange('resources/cases/' + caseId), 'enteredBy'),
  );
  if (
    receipt.caseId !== caseId ||
    receipt.scope.meetId !== clerk.meetId ||
    receipt.enteredByPrincipalId !== clerk.principalId
  )
    throw new Error('The receipt is outside this desk.');
  const file = await open(options.file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const source = await measure(file);
    if (submission) {
      if (documentRef(submission.operation, submission.payload) !== source.expectedDigest)
        throw new Error('The supplied original does not match the document reference.');
      await preserve(submitter, file, source, submission, receipt.scope);
      try {
        const entryId = await clerk.command(submission, 'ledger-outcomes');
        return { caseId, entryId, documentDigest: source.expectedDigest };
      } catch (error) {
        throw new Error(
          `Original verified (${source.expectedDigest}). Check the command result before resubmitting. ${error.message}`,
          { cause: error },
        );
      }
    }
    const entryId = validateRecord('Id', options.entry);
    const entry = validateRecord('LedgerOutcome', await clerk.exchange('resources/ledger-outcomes/' + entryId));
    const operation = {
      PARTY_SUBMISSION: 'RecordPartySubmission',
      EXTERNAL_DECISION_EVIDENCE: 'RecordExternalDecisionEvidence',
    }[entry.resourceKind];
    if (
      entry.resourceId !== entryId ||
      !operation ||
      !isDeepStrictEqual(entry.relatedRefs, [resourceRef('cases', caseId)])
    )
      throw new Error('The document entry is not for this case.');
    const record = readClerkAttribution(
      await clerk.exchange('blobs/' + entry.recordDigest, {
        content: 'record',
        expectedDigest: entry.recordDigest,
      }),
      'recordedBy',
    );
    if (
      record.workspaceId !== clerk.workspaceId ||
      record.caseId !== caseId ||
      record.entryId !== entryId ||
      record.recordedByPrincipalId !== clerk.principalId ||
      record.operation !== operation
    )
      throw new Error('The archived entry does not match the case.');
    validateRecord('CaseEntryRecorder', {
      recordedByPrincipalId: record.recordedByPrincipalId,
      recordedByPersonId: record.recordedByPersonId,
    });
    const documentDigest = documentRef(operation, record);
    await verifyDocument(submitter, caseId, documentDigest);
    return {
      caseId,
      entryId,
      documentDigest,
      suppliedDigest: source.expectedDigest,
      comparison: documentDigest === source.expectedDigest ? 'MATCH' : 'DIFFERENT_BYTES',
    };
  } finally {
    await file.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const {
      positionals: [action],
      values,
    } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        ['clerk', 'submitter', 'file', 'command', 'case', 'entry', 'custodian', 'hold', 'upload'].map((key) => [
          key,
          { type: 'string' },
        ]),
      ),
    });
    const result = await receiptEvidence(action, values);
    console.log(JSON.stringify(result));
    if (result.comparison === 'DIFFERENT_BYTES' || (action === 'inspect-hold' && result.uploadState !== 'VERIFIED'))
      process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
