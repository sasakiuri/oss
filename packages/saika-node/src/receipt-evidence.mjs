// SPDX-License-Identifier: Apache-2.0
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { readClerkAttribution } from '@sasakiuri/saika-protocol/v3/clerk-attribution';

import { runCli } from './app/cli.mjs';
import { checkEnrollment, openOfficeClient, readReviewedCommand, reviewedFor } from './client/office-client.mjs';
import { measureOriginal, uploadOriginal } from './client/office-upload.mjs';
import { reviewFiledTimetable } from './records/procedures/filed-timetable.mjs';
import { resourceRef, validateRecord } from './wire.mjs';

function verifyDocument(submitter, caseId, digest) {
  return submitter.exchange('blobs/' + digest + '/cases/' + caseId, { content: 'digest', expectedDigest: digest });
}

async function compareDocument(submitter, reference, documentDigest, suppliedDigest) {
  await verifyDocument(submitter, reference.caseId, documentDigest);
  return {
    ...reference,
    documentDigest,
    suppliedDigest,
    comparison: documentDigest === suppliedDigest ? 'MATCH' : 'DIFFERENT_BYTES',
  };
}

async function preserve(submitter, file, source, submission, scope) {
  const { expectedDigest } = source;
  try {
    await verifyDocument(submitter, submission.payload.caseId, expectedDigest);
    return;
  } catch (error) {
    if (error.status !== 404 || error.code !== 'NOT_FOUND') throw error;
  }
  return uploadOriginal(submitter, file, source, submission, scope, 'application/octet-stream');
}

function documentRef(operation, payload) {
  if (operation === 'RecordExternalDecisionEvidence') return validateRecord('Digest', payload.documentDigest);
  const references = payload.evidenceRefs;
  if (
    (payload.submissionKind !== 'EVIDENCE' && !(payload.submissionKind === 'RESPONSE' && payload.hearing)) ||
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

async function compareFiledReceiptClocks(options) {
  const keys = actions['clock-interval'].options;
  if (Object.keys(options).length !== keys.length || !keys.every((k) => options[k]))
    throw new Error('Use clock-interval with --clerk, --from-case, --to-case and --max-drift-ms.');
  const fromId = validateRecord('Id', options['from-case']),
    toId = validateRecord('Id', options['to-case']);
  const allowed = validateRecord('Counter', options['max-drift-ms']);
  const client = await openOfficeClient(options.clerk);
  await checkEnrollment(client);
  const params = new URLSearchParams({ until: toId, maxDriftMs: allowed });
  const report = validateRecord(
    'ReceiptClockInterval',
    await client.exchange('resources/cases/' + fromId + '/recording-clock?' + params),
  );
  if (
    report.from.caseId !== fromId ||
    report.to.caseId !== toId ||
    report.allowedDriftMs !== allowed ||
    [report.from, report.to].some((r) => r.meetId !== client.meetId || r.workspaceId !== client.workspaceId)
  )
    throw new Error('The returned comparison belongs to a different filing or tolerance.');
  return report;
}

async function openReceipt(options, submitting = false) {
  const intake = options['intake-document'];
  if (intake !== undefined) validateRecord('Digest', intake);
  const [clerk, submitter] = await Promise.all([openOfficeClient(options.clerk), openOfficeClient(options.submitter)]);
  for (const field of ['origin', 'workspaceId', 'meetId', 'principalId', 'serverPublicKeySha256']) {
    if (clerk[field] !== submitter[field])
      throw new Error('Both grants must belong to the same Node, workspace, meet and person.');
  }
  const submission = submitting ? await readReviewedCommand(options.command) : null;
  const caseId = validateRecord('Id', submission?.payload.caseId ?? options.case);
  if (
    submission &&
    (!reviewedFor(clerk, submission, ['RecordPartySubmission', 'RecordExternalDecisionEvidence']) ||
      submission.targetId !== caseId)
  )
    throw new Error('The submission must address the enrolled case and workspace.');
  for (const [reader, required] of [
    [clerk, submission ? [submission.operation] : []],
    [submitter, ['BeginBlobUpload', 'CompleteBlobUpload']],
  ]) {
    const caps = await checkEnrollment(reader);
    if (submitting && (caps.mode !== 'ACTIVE' || !required.every((op) => caps.supportedCommands?.includes(op))))
      throw new Error('The Node has not granted the required commands.');
  }
  const receipt = validateRecord(
    'ProcedureCase',
    readClerkAttribution(
      await clerk.exchange('resources/cases/' + caseId + (intake ? '?revision=1' : '')),
      'enteredBy',
    ),
  );
  if (
    receipt.caseId !== caseId ||
    receipt.scope.meetId !== clerk.meetId ||
    receipt.enteredByPrincipalId !== clerk.principalId
  )
    throw new Error('The receipt is outside this desk.');
  return { clerk, submitter, caseId, receipt, submission, intake };
}

async function withOriginal(options, desk, run) {
  const file = await open(options.file, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const source = await measureOriginal(file);
    return await run(desk, file, source, options);
  } finally {
    await file.close();
  }
}

async function submitDocument({ clerk, submitter, caseId, receipt, submission }, file, source) {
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

async function compareOriginal({ clerk, submitter, caseId, receipt, intake }, _file, source, options) {
  if (intake) {
    if (receipt.caseRevision !== '1' || !receipt.evidenceRefs.some((ref) => ref.digest === intake))
      throw new Error('The selected document is not attached to the original receipt.');
    return await compareDocument(
      submitter,
      { caseId, receiptNumber: receipt.receiptNumber, caseRevision: receipt.caseRevision },
      intake,
      source.expectedDigest,
    );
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
  return await compareDocument(submitter, { caseId, entryId }, documentDigest, source.expectedDigest);
}

async function checkSchedule(options) {
  const { submitter, caseId, receipt, intake } = await openReceipt(options);
  if (
    receipt.caseKind !== 'SCHEDULE_VARIATION' ||
    receipt.caseRevision !== '1' ||
    !receipt.evidenceRefs.some((ref) => ref.kind === 'DOCUMENT' && ref.digest === intake)
  )
    throw new Error('Select a timetable document on the original schedule variation receipt.');
  const filed = await submitter.exchange('blobs/' + intake + '/cases/' + caseId, {
    content: 'record',
    expectedDigest: intake,
  });
  return {
    caseId,
    receiptNumber: receipt.receiptNumber,
    documentDigest: intake,
    ...reviewFiledTimetable(filed, receipt.scope),
  };
}

const usage = 'Use submit or compare with --clerk, --submitter and --file.';
const originalOptions = ['clerk', 'submitter', 'file'];
function requireOriginal(options) {
  if (!originalOptions.every((key) => options[key])) throw new Error(usage);
}

// Only clock-interval requires exactly its own keys. The other commands allow some
// extra options and distinguish empty strings from absent options in different ways.
const actions = {
  'clock-interval': {
    options: ['clerk', 'from-case', 'to-case', 'max-drift-ms'],
    run: compareFiledReceiptClocks,
    review: (result) => result.state !== 'SAME_EPOCH',
  },
  'inspect-hold': {
    options: ['custodian', 'case', 'hold', 'upload'],
    run: inspectHold,
    review: (result) => result.uploadState !== 'VERIFIED',
  },
  'check-schedule': {
    options: ['clerk', 'submitter', 'case', 'intake-document'],
    run(options) {
      if (
        !options.clerk ||
        !options.submitter ||
        !options.case ||
        !options['intake-document'] ||
        options.entry ||
        options.file ||
        options.command
      )
        throw new Error('Use check-schedule with --clerk, --submitter, --case and --intake-document.');
      return checkSchedule(options);
    },
  },
  submit: {
    options: [...originalOptions, 'command'],
    async run(options) {
      requireOriginal(options);
      if (!options.command || options.case || options.entry || options['intake-document'] !== undefined)
        throw new Error('Submit requires the reviewed --command file.');
      return withOriginal(options, await openReceipt(options, true), submitDocument);
    },
  },
  compare: {
    options: [...originalOptions, 'case', 'entry', 'intake-document'],
    async run(options) {
      requireOriginal(options);
      if (
        !options.case ||
        (options.entry !== undefined) === (options['intake-document'] !== undefined) ||
        options.command
      )
        throw new Error('Compare requires --case and exactly one of --entry or --intake-document.');
      return withOriginal(options, await openReceipt(options), compareOriginal);
    },
  },
};

export async function receiptEvidence(action, options) {
  if (typeof action !== 'string' || !Object.hasOwn(actions, action)) throw new Error(usage);
  return actions[action].run(options);
}

runCli(import.meta.main, async () => {
  const names = Object.values(actions).flatMap(({ options }) => options);
  const {
    positionals: [action],
    values,
  } = parseArgs({
    allowPositionals: true,
    options: Object.fromEntries(names.map((key) => [key, { type: 'string' }])),
  });
  const result = await receiptEvidence(action, values);
  console.log(JSON.stringify(result));
  if (result.comparison === 'DIFFERENT_BYTES' || actions[action].review?.(result)) process.exitCode = 2;
});
