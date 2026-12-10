// SPDX-License-Identifier: MIT
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { measureOriginal, uploadOriginal } from './office-upload.mjs';
import { authorityPayloadDigest } from './procedure-validation.mjs';
import { readCommand, validateRecord } from './wire.mjs';

async function compareEntry(client, submissionId, entryId) {
  const read = async (id) => {
    const filing = validateRecord(
      'VenueEntryFiling',
      await client.exchange('resources/venue-submissions/' + id + '/entries/' + entryId),
    );
    const { receipt, result } = filing;
    if (
      filing.entryId !== entryId ||
      receipt.submissionId !== id ||
      receipt.meetId !== client.meetId ||
      receipt.workspaceId !== client.workspaceId
    )
      throw new Error('The filing belongs to a different entry, edition or meet.');
    if (result?.qualification && !receipt.artifactRefs.some((ref) => ref.digest === result.qualification.sourceDigest))
      throw new Error('The qualification source is missing from the filed edition.');
    return filing;
  };
  const after = await read(submissionId);
  const parent = after.receipt.previousSubmissionId;
  const before = parent ? await read(parent) : null;
  if (
    before &&
    (before.receipt.venueId !== after.receipt.venueId ||
      before.receipt.scopeId !== after.receipt.scopeId ||
      before.receipt.scopeDigest !== after.receipt.scopeDigest ||
      BigInt(before.receipt.meetRevision) >= BigInt(after.receipt.meetRevision))
  )
    throw new Error('The previous filing belongs to a different venue or submission history.');
  if (!before?.result && !after.result) throw new Error('Neither edition contains a filing for this entry.');

  const values = (result) =>
    result
      ? {
          reportedResult: result.reportedResult,
          ...(result.attempt && { attemptId: result.attempt.slot.attemptId }),
          ...result.qualification,
        }
      : {};
  const previous = values(before?.result),
    current = values(after.result);
  const differences = [];
  for (const field of new Set([...Object.keys(previous), ...Object.keys(current)])) {
    if (!isDeepStrictEqual(previous[field], current[field]))
      differences.push({ field, before: previous[field], after: current[field] });
  }
  return { entryId, before, after, differences };
}

export async function venueResultsDesk(action, options) {
  const client = await openOfficeClient(options.enrollment);
  const caps = await checkEnrollment(client);
  async function archiveStatus(id) {
    const receipt = validateRecord(
      'ArchivedInputReceipt',
      await client.exchange('resources/jobs/' + id + '/archived-input'),
    );
    const { job, interpretation } = receipt;
    if (
      receipt.workspaceId !== client.workspaceId ||
      receipt.meetId !== client.meetId ||
      job.jobId !== id ||
      job.resultRef?.kind !== 'interpretations' ||
      job.resultRef.id !== interpretation.interpretationId ||
      !interpretation.affectedScopeIds.includes(receipt.unassignedSource?.assignment?.scopeId ?? receipt.scopeId) ||
      (interpretation.status === 'PENDING'
        ? interpretation.interpretationId !== id
        : interpretation.supersedesInterpretationId !== id)
    )
      throw new Error('Unexpected archive input receipt.');
    return receipt;
  }
  if (action === 'input-status') return archiveStatus(validateRecord('Id', options.job));
  if (action === 'compare-entry')
    return compareEntry(client, validateRecord('Id', options.submission), validateRecord('Id', options.entry));
  if (action === 'entry-order') {
    const decision = validateRecord('Id', options.decision);
    const entryId = validateRecord('Id', options.entry);
    const order = validateRecord(
      'ArchivedEntryOrder',
      await client.exchange('resources/decisions/' + decision + '/entry-order?' + new URLSearchParams({ entryId })),
    );
    if (
      caps.mode !== 'ACTIVE' ||
      order.decisionId !== decision ||
      order.input.entryId !== entryId ||
      order.workspaceId !== client.workspaceId ||
      order.meetId !== client.meetId
    )
      throw new Error('Unexpected archived entry order.');
    return order;
  }
  if (action === 'status') {
    const scopeId = validateRecord('Id', options['scope-id']);
    const path = 'result-scopes/' + scopeId + '/venue-results';
    let page = validateRecord('VenueResultPage', await client.exchange(path));
    if (caps.mode !== 'ACTIVE' || page.scopeId !== scopeId) throw new Error('Unexpected venue result scope or mode.');
    const { rows, snapshot, registerDigest, meetRevision } = page;
    while (page.next !== null) {
      if (!page.rows.length || page.next !== String(rows.length)) throw new Error('Invalid venue result continuation.');
      page = validateRecord(
        'VenueResultPage',
        await client.exchange(path + '?' + new URLSearchParams({ from: page.next, snapshot })),
      );
      if (
        page.scopeId !== scopeId ||
        page.snapshot !== snapshot ||
        page.registerDigest !== registerDigest ||
        page.meetRevision !== meetRevision
      )
        throw new Error('Venue results changed during reading.');
      rows.push(...page.rows);
    }
    return { scopeId, registerDigest, meetRevision, snapshot, rows };
  }
  const cmd = readCommand(await readLocalRecord(options.command));
  if (action === 'candidate-sources') {
    if (caps.mode !== 'ACTIVE' || cmd.workspaceId !== client.workspaceId || cmd.operation !== 'CreateResultCandidate')
      throw new Error('Expected a candidate command for the active workspace.');
    const { scopeId, purpose, caseCoverageId } = cmd.payload;
    const path = 'result-scopes/' + scopeId + '/candidate-sources?' + new URLSearchParams({ purpose, caseCoverageId });
    const result = validateRecord('CandidateVenueSources', await client.exchange(path));
    const { cutDigest, ...cut } = result;
    if (
      cut.workspaceId !== client.workspaceId ||
      cut.scopeId !== scopeId ||
      cut.purpose !== purpose ||
      cut.receipt.scopeId !== scopeId ||
      (cut.receipt.dependency && cut.receipt.coverageId !== caseCoverageId) ||
      authorityPayloadDigest(cut) !== cutDigest
    )
      throw new Error('The venue input cut differs from the requested basis.');
    return result;
  }
  if (['import-source', 'withdraw-input'].includes(action)) {
    const operation = action === 'import-source' ? 'ImportManualEvidence' : 'CancelJob';
    if (
      caps.mode !== 'ACTIVE' ||
      cmd.workspaceId !== client.workspaceId ||
      cmd.operation !== operation ||
      !caps.supportedCommands.includes(operation)
    )
      throw new Error('An authorized archived input command for this workspace is required.');
    return archiveStatus(await client.command(cmd, 'jobs', cmd.targetId));
  }
  const archiveAttachment = action === 'attach-source' || action === 'attach-source-index';
  if (
    caps.mode !== 'ACTIVE' ||
    cmd.workspaceId !== client.workspaceId ||
    (archiveAttachment
      ? cmd.operation !== 'ImportManualEvidence' || cmd.targetId !== cmd.payload.importId
      : cmd.operation !== 'SubmitVenueResult' ||
        cmd.targetId !== cmd.payload.submissionId ||
        cmd.payload.manifest.meetId !== client.meetId)
  )
    throw new Error('Expected a reviewed venue submission for the active workspace and meet.');
  if (action === 'attach' || archiveAttachment) {
    const scope = validateRecord('Scope', parseWireJson(await readLocalRecord(options.scope)));
    if (
      scope.meetId !== client.meetId ||
      !caps.supportedCommands.includes('BeginBlobUpload') ||
      !caps.supportedCommands.includes('CompleteBlobUpload')
    )
      throw new Error('An evidence enrollment for this meet is required.');
    const file = await open(options.file, constants.O_RDONLY | constants.O_NONBLOCK);
    try {
      const source = await measureOriginal(file);
      if (action === 'attach-source-index') {
        const listed = cmd.payload.evidenceRefs.some(
          (ref) => ref.kind === 'DOCUMENT' && ref.digest === source.expectedDigest,
        );
        if (!listed || Number(source.expectedSize) > 262144)
          throw new Error('List this archived record index as a document in the import command.');
        const mediaType = 'application/vnd.saika.archived-record-index+json';
        await uploadOriginal(client, file, source, cmd, scope, mediaType, cmd.commandId + '/' + source.expectedDigest);
        return { digest: source.expectedDigest, sizeBytes: source.expectedSize, mediaType };
      }
      if (action === 'attach-source') {
        const { sourceArtifactDigest, recordManifestDigest, scopeReview } = cmd.payload;
        const hash = source.expectedDigest;
        if (hash !== sourceArtifactDigest && hash !== recordManifestDigest && hash !== scopeReview?.documentDigest)
          throw new Error('File does not match the reviewed import command.');
        const mediaType =
          hash === recordManifestDigest
            ? 'application/vnd.saika.venue-results+json'
            : hash === scopeReview?.documentDigest
              ? 'application/json'
              : 'application/octet-stream';
        await uploadOriginal(client, file, source, cmd, scope, mediaType, cmd.commandId + '/' + hash);
        return { digest: hash, sizeBytes: source.expectedSize, mediaType };
      }
      const artifact = cmd.payload.manifest.artifactRefs.find(
        (a) => a.digest === source.expectedDigest && a.sizeBytes === source.expectedSize,
      );
      if (!artifact) throw new Error('The original does not match a reviewed artifact digest and size.');
      await uploadOriginal(client, file, source, cmd, scope, artifact.mediaType, cmd.commandId + '/' + artifact.digest);
      return artifact;
    } finally {
      await file.close();
    }
  }
  if (action === 'forward') {
    const owner = await openOfficeClient(options['owner-enrollment']);
    const source = await checkEnrollment(owner);
    if (source.mode !== 'ACTIVE' || owner.meetId !== client.meetId || owner.workspaceId !== client.workspaceId)
      throw new Error('The owner enrollment belongs to another meet or workspace.');
    const stored = validateRecord(
      'VenueSubmissionRecord',
      await owner.exchange('resources/venue-submissions/' + cmd.targetId),
    );
    if (
      !stored.ownerAttestation ||
      stored.submissionId !== cmd.targetId ||
      stored.workspaceId !== client.workspaceId ||
      stored.meetId !== client.meetId ||
      stored.venueId !== cmd.payload.manifest.venueId ||
      stored.manifestDigest !== authorityPayloadDigest(cmd.payload.manifest)
    )
      throw new Error('The owner ledger has no attestation for this exact submission.');
    cmd.payload.ownerAttestation = stored.ownerAttestation;
  }
  if (!['submit', 'forward'].includes(action) || !caps.supportedCommands.includes(cmd.operation))
    throw new Error('Venue submission is unavailable.');
  const id = await client.command(cmd, 'venue-submissions', cmd.targetId);
  const receipt = validateRecord('VenueSubmissionRecord', await client.exchange('resources/venue-submissions/' + id));
  if (
    receipt.submissionId !== id ||
    receipt.workspaceId !== client.workspaceId ||
    receipt.meetId !== client.meetId ||
    receipt.venueId !== cmd.payload.manifest.venueId ||
    (cmd.payload.ownerAttestation && !isDeepStrictEqual(receipt.ownerAttestation, cmd.payload.ownerAttestation)) ||
    receipt.manifestDigest !== authorityPayloadDigest(cmd.payload.manifest)
  )
    throw new Error('The receipt differs from the submitted edition.');
  return receipt;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        [
          'enrollment',
          'scope-id',
          'scope',
          'command',
          'file',
          'entry',
          'decision',
          'submission',
          'job',
          'owner-enrollment',
        ].map((k) => [k, { type: 'string' }]),
      ),
    });
    const [action] = positionals;
    const fields = {
      status: ['enrollment', 'scope-id'],
      'attach-source': ['enrollment', 'scope', 'command', 'file'],
      'attach-source-index': ['enrollment', 'scope', 'command', 'file'],
      'import-source': ['enrollment', 'command'],
      'withdraw-input': ['enrollment', 'command'],
      'input-status': ['enrollment', 'job'],
      'compare-entry': ['enrollment', 'submission', 'entry'],
      'entry-order': ['enrollment', 'entry', 'decision'],
      attach: ['enrollment', 'scope', 'command', 'file'],
      submit: ['enrollment', 'command'],
      forward: ['enrollment', 'owner-enrollment', 'command'],
      'candidate-sources': ['enrollment', 'command'],
    }[action];
    if (
      positionals.length !== 1 ||
      !Array.isArray(fields) ||
      fields.length !== Object.keys(values).length ||
      fields.some((k) => !values[k])
    )
      throw new Error(
        'Use --enrollment FILE with attach-source --scope FILE --command FILE --file ORIGINAL, attach-source-index --scope FILE --command FILE --file INDEX, import-source --command FILE, input-status --job ID, withdraw-input --command FILE, status --scope-id ID, compare-entry --submission ID --entry ID, entry-order --decision ID --entry ID, attach --scope FILE --command FILE --file ORIGINAL, submit --command FILE, forward --owner-enrollment FILE --command FILE or candidate-sources --command FILE.',
      );
    console.log(JSON.stringify(await venueResultsDesk(action, values), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
