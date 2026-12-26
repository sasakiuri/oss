// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { isDeepStrictEqual } from 'node:util';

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
import { authorityPayloadDigest } from './procedure-validation.mjs';
import { validateRecord, wireRecordLimit } from './wire.mjs';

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

/**
 * @typedef {object} Desk An opened office client and its checked capabilities.
 * @property {Awaited<ReturnType<typeof openOfficeClient>>} client
 * @property {any} caps
 */

/** The archived input receipt of job `id`, checked against its interpretation and this meet. */
async function archiveStatus({ client }, id) {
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

const reviewedRefusal = 'Expected a reviewed venue submission for the active workspace and meet.';

/** The reviewed import of an archived venue source, for the active workspace. */
async function reviewedImport({ client, caps }, options) {
  const cmd = await readReviewedCommand(options.command);
  if (
    caps.mode !== 'ACTIVE' ||
    !reviewedFor(client, cmd, ['ImportManualEvidence']) ||
    cmd.targetId !== cmd.payload.importId
  )
    throw new Error(reviewedRefusal);
  return cmd;
}

/** The reviewed venue submission, for the active workspace and meet. */
async function reviewedSubmission({ client, caps }, options) {
  const cmd = await readReviewedCommand(options.command);
  if (
    caps.mode !== 'ACTIVE' ||
    !reviewedFor(client, cmd, ['SubmitVenueResult']) ||
    cmd.targetId !== cmd.payload.submissionId ||
    cmd.payload.manifest.meetId !== client.meetId
  )
    throw new Error(reviewedRefusal);
  return cmd;
}

/** Uploads a local original of a reviewed command under the scope file, classified by `classify`. */
async function attachReviewed({ client, caps }, options, cmd, classify) {
  const scope = validateRecord('Scope', parseWireJson(await readLocalRecord(options.scope)));
  if (
    scope.meetId !== client.meetId ||
    !caps.supportedCommands.includes('BeginBlobUpload') ||
    !caps.supportedCommands.includes('CompleteBlobUpload')
  )
    throw new Error('An evidence enrollment for this meet is required.');
  return attachOriginal(client, options.file, cmd, scope, classify);
}

/** Sends a reviewed submission this enrollment is offered, and checks the receipt the Node records. */
async function sendSubmission({ client, caps }, cmd) {
  if (!caps.supportedCommands.includes(cmd.operation)) throw new Error('Venue submission is unavailable.');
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

/** Sends a reviewed archived input command (`operation`) and returns the input receipt of its job. */
const archivedInputCommand = (operation) => ({
  options: ['enrollment', 'command'],
  async run(desk, options) {
    const { client, caps } = desk;
    const cmd = await readReviewedCommand(options.command);
    if (caps.mode !== 'ACTIVE' || !reviewedFor(client, cmd, [operation]) || !caps.supportedCommands.includes(operation))
      throw new Error('An authorized archived input command for this workspace is required.');
    return archiveStatus(desk, await client.command(cmd, 'jobs', cmd.targetId));
  },
});

/** @type {Record<string, { options: string[], run: (desk: Desk, options: any) => Promise<any> }>} */
const actions = {
  status: {
    options: ['enrollment', 'scope-id'],
    async run({ client, caps }, options) {
      const scopeId = validateRecord('Id', options['scope-id']);
      const path = 'result-scopes/' + scopeId + '/venue-results';
      let page = validateRecord('VenueResultPage', await client.exchange(path));
      if (caps.mode !== 'ACTIVE' || page.scopeId !== scopeId) throw new Error('Unexpected venue result scope or mode.');
      const { rows, snapshot, registerDigest, meetRevision } = page;
      while (page.next !== null) {
        if (!page.rows.length || page.next !== String(rows.length))
          throw new Error('Invalid venue result continuation.');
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
    },
  },
  'attach-source': {
    options: ['enrollment', 'scope', 'command', 'file'],
    async run(desk, options) {
      const cmd = await reviewedImport(desk, options);
      return attachReviewed(desk, options, cmd, (source) => {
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
        return { mediaType, result: { digest: hash, sizeBytes: source.expectedSize, mediaType } };
      });
    },
  },
  'attach-source-index': {
    options: ['enrollment', 'scope', 'command', 'file'],
    async run(desk, options) {
      const cmd = await reviewedImport(desk, options);
      return attachReviewed(desk, options, cmd, (source) => {
        const listed = cmd.payload.evidenceRefs.some(
          (ref) => ref.kind === 'DOCUMENT' && ref.digest === source.expectedDigest,
        );
        if (!listed || Number(source.expectedSize) > wireRecordLimit)
          throw new Error('List this archived record index as a document in the import command.');
        const mediaType = 'application/vnd.saika.archived-record-index+json';
        return { mediaType, result: { digest: source.expectedDigest, sizeBytes: source.expectedSize, mediaType } };
      });
    },
  },
  'import-source': archivedInputCommand('ImportManualEvidence'),
  'withdraw-input': archivedInputCommand('CancelJob'),
  'input-status': {
    options: ['enrollment', 'job'],
    run: (desk, options) => archiveStatus(desk, validateRecord('Id', options.job)),
  },
  'compare-entry': {
    options: ['enrollment', 'submission', 'entry'],
    run: ({ client }, options) =>
      compareEntry(client, validateRecord('Id', options.submission), validateRecord('Id', options.entry)),
  },
  'entry-order': {
    options: ['enrollment', 'entry', 'decision'],
    async run({ client, caps }, options) {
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
    },
  },
  attach: {
    options: ['enrollment', 'scope', 'command', 'file'],
    async run(desk, options) {
      const cmd = await reviewedSubmission(desk, options);
      return attachReviewed(desk, options, cmd, (source) => {
        const artifact = cmd.payload.manifest.artifactRefs.find(
          (a) => a.digest === source.expectedDigest && a.sizeBytes === source.expectedSize,
        );
        if (!artifact) throw new Error('The original does not match a reviewed artifact digest and size.');
        return { mediaType: artifact.mediaType, result: artifact };
      });
    },
  },
  submit: {
    options: ['enrollment', 'command'],
    run: async (desk, options) => sendSubmission(desk, await reviewedSubmission(desk, options)),
  },
  forward: {
    options: ['enrollment', 'owner-enrollment', 'command'],
    async run(desk, options) {
      const { client } = desk;
      const cmd = await reviewedSubmission(desk, options);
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
      // The submission is forwarded with the attestation the owner's ledger recorded.
      cmd.payload.ownerAttestation = stored.ownerAttestation;
      return sendSubmission(desk, cmd);
    },
  },
  'candidate-sources': {
    options: ['enrollment', 'command'],
    async run({ client, caps }, options) {
      const cmd = await readReviewedCommand(options.command);
      if (caps.mode !== 'ACTIVE' || !reviewedFor(client, cmd, ['CreateResultCandidate']))
        throw new Error('Expected a candidate command for the active workspace.');
      const { scopeId, purpose, caseCoverageId } = cmd.payload;
      const path =
        'result-scopes/' + scopeId + '/candidate-sources?' + new URLSearchParams({ purpose, caseCoverageId });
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
    },
  },
};

/** Called directly with an action the command line refuses: a reviewed submission that is not sent. */
const otherAction = {
  async run(desk, options) {
    await reviewedSubmission(desk, options);
    throw new Error('Venue submission is unavailable.');
  },
};

export async function venueResultsDesk(action, options) {
  const client = await openOfficeClient(options.enrollment);
  const caps = await checkEnrollment(client);
  return (Object.hasOwn(actions, action) ? actions[action] : otherAction).run({ client, caps }, options);
}

runCli(import.meta.main, async () => {
  const { action, values } = readAction(
    Object.fromEntries(Object.entries(actions).map(([name, { options }]) => [name, options])),
    'Use --enrollment FILE with attach-source --scope FILE --command FILE --file ORIGINAL, attach-source-index --scope FILE --command FILE --file INDEX, import-source --command FILE, input-status --job ID, withdraw-input --command FILE, status --scope-id ID, compare-entry --submission ID --entry ID, entry-order --decision ID --entry ID, attach --scope FILE --command FILE --file ORIGINAL, submit --command FILE, forward --owner-enrollment FILE --command FILE or candidate-sources --command FILE.',
  );
  console.log(JSON.stringify(await venueResultsDesk(action, values), null, 2));
});
