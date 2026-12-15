// SPDX-License-Identifier: MIT
// The offline archive tool (README, "Back up and restore"). Each command is one row of `commands`: its usage, the
// positional arguments and options it takes, and what it runs. A check of a verified archive is a reader module
// in records/archive plus one `report` row. The snapshot library is records/archive/archive-snapshot.mjs.
import { createPublicKey } from 'node:crypto';
import { join } from 'node:path';
import { parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { runCli } from './app/cli.mjs';
import { officeProtocol, requireOfficeProtocol } from './app/office-protocol.mjs';
import { assessArchivedObservation } from './archive-observation-assessment.mjs';
import { readFiledReadingComparison } from './archive-reading-comparison.mjs';
import { readLocalRecord } from './client/office-client.mjs';
import { digestFile, publishDirectory, writePrivateJson } from './ledger/private-directory.mjs';
import { readAssessmentPapers } from './records/archive/archive-assessment-papers.mjs';
import { compareArchivedCases, readArchivedCase } from './records/archive/archive-case-history.mjs';
import { readFiledCollection } from './records/archive/archive-collection.mjs';
import { readEligibilityReviews } from './records/archive/archive-eligibility-reviews.mjs';
import { readArchivedIntervalAccounting } from './records/archive/archive-interval-accounting.mjs';
import { protectArchive, readProtectionStatus } from './records/archive/archive-protection.mjs';
import { readPublicRuling } from './records/archive/archive-public-ruling.mjs';
import { comparePublicationRules } from './records/archive/archive-publication.mjs';
import { inspectResultCopy, inspectVenueReturn } from './records/archive/archive-result-copy.mjs';
import {
  checkArchivedSelection,
  compareArchivedRankingPapers,
  draftArchivedSelection,
} from './records/archive/archive-selection.mjs';
import {
  compareRecords,
  createArchive,
  inspectArchive,
  restoreArchive,
  verifyArchive,
} from './records/archive/archive-snapshot.mjs';
import { compareVenueOrigin } from './records/archive/archive-venue-origin.mjs';
import { exportLegacyRuling } from './records/archive/legacy-protest-ruling.mjs';
import { readArchivedSelectionWithdrawal } from './records/procedures/filed-selection-withdrawal.mjs';
import { readArchivedRosterRegister } from './records/procedures/office-roster-ruling.mjs';
import { validateRecord } from './wire.mjs';

const id = (value) => validateRecord('Id', value);
const digest = (value) => validateRecord('Digest', value);

// The fields each command prints before its report. They differ between commands as issued; a uniform envelope
// would change the operator's output.
const archived = (manifest) => ({ archivedAt: manifest.createdAt, archiveSha256: manifest.file.sha256 });
const selectionNeedsReview = (report) =>
  !['CONSISTENT_WITH_ISSUED_RANKS', 'CONSISTENT_WITH_FILED_RULING'].includes(report.state);

/**
 * A check that runs one reader on a verified archive, the command's first positional argument, pinned by
 * `--sha256` when given. `input` validates the other positional arguments and reads local files, in order, before
 * the archive is opened; `read(db, identity, input)` reports on the snapshot. The output is `envelope(manifest)`
 * followed by the report, with exit code 2 when `review(report)` holds.
 */
function report({ usage, positionals, accepts, input, read, envelope = archived, review }) {
  return {
    usage,
    positionals,
    options: ['sha256'],
    accepts,
    async run([archive, ...rest], values) {
      const given = await input(rest, values);
      const inspected = await inspectArchive(archive, values.sha256, (db, identity) => read(db, identity, given));
      return { result: { ...envelope(inspected.manifest), ...inspected.report }, review: review?.(inspected.report) };
    },
  };
}

/** Reads independently kept records as local JSON files (regular files within the wire size limit). */
async function loadRecords(files) {
  const records = [];
  for (const file of files) records.push(parseWireJson(await readLocalRecord(file)));
  return records;
}

// In usage order. `positionals` counts the positional arguments after the command name; `options` lists which of
// --sha256, --decision and --receipt the command reads (any other of them prints the usage), and `accepts` adds
// conditions on the command line. Options that belong to particular commands are checked by `optionOwners`.
const commands = {
  'export-observation-assessment': {
    usage:
      'export-observation-assessment ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST NEW_DIRECTORY --sha256 LEDGER_SHA256',
    positionals: 5,
    options: ['sha256'],
    async run([archive, decisionId, entryId, sourceDigest, destination], values) {
      if (!values.sha256) throw new Error('Supply the independently recorded SHA-256 of the closed archive.');
      const observation = { decisionId: id(decisionId), entryId: id(entryId), sourceDigest: digest(sourceDigest) };
      const { manifest, report } = await inspectArchive(archive, values.sha256, (db, identity) =>
        assessArchivedObservation(db, identity, observation),
      );
      const result = await publishDirectory(destination, 'report', async (stage) => {
        const file = join(stage, 'assessment.json');
        await writePrivateJson(file, {
          archiveSha256: manifest.file.sha256,
          archivedAt: manifest.createdAt,
          ...report,
        });
        return { file: 'report/assessment.json', ...(await digestFile(file)) };
      });
      return { result };
    },
  },
  'inspect-collection': report({
    usage: 'inspect-collection ARCHIVE CASE_ID PLAN_DIGEST --sha256 LEDGER_SHA256',
    positionals: 3,
    input: ([caseId, planDigest]) => ({ caseId: id(caseId), planDigest: digest(planDigest) }),
    read: readFiledCollection,
    review: (report) => report.missingRequiredSegmentIds.length || report.unresolvedSealedSegmentIds?.length,
  }),
  protect: {
    usage: 'protect DATABASE ARCHIVE_ROOT --storage-evidence FILE --archive-receipt RECEIPT_DIRECTORY',
    positionals: 2,
    // As issued, protect and protection-status do not check --sha256, --decision or --receipt.
    ignoresOtherOptions: true,
    accepts: (_, values) => Boolean(values['archive-receipt'] && values['storage-evidence']),
    async run([database, root], values) {
      try {
        return { result: await protectArchive(database, root, values['archive-receipt'], values['storage-evidence']) };
      } catch (error) {
        const protection = await readProtectionStatus(root, values['archive-receipt']).catch(() => ({
          state: 'RECEIPT_UNAVAILABLE',
          recoveryPointAgeMs: null,
          lastVerified: null,
        }));
        // The tool prints the last confirmed status before the failure.
        throw Object.assign(error, { report: { state: 'BACKUP_FAILED', protection } });
      }
    },
  },
  'protection-status': {
    usage: 'protection-status ARCHIVE_ROOT --archive-receipt RECEIPT_DIRECTORY',
    positionals: 1,
    ignoresOtherOptions: true,
    accepts: (_, values) => Boolean(values['archive-receipt']),
    run: async ([root], values) => ({ result: await readProtectionStatus(root, values['archive-receipt']) }),
  },
  'protocol-info': {
    usage: 'protocol-info',
    positionals: 0,
    options: [],
    run: async () => ({ result: officeProtocol() }),
  },
  'export-legacy-ruling': {
    usage: 'export-legacy-ruling LEGACY_DATABASE CASE_ID ENTRY_ID NEW_DIRECTORY --sha256 DIGEST',
    positionals: 4,
    options: ['sha256'],
    run: async ([database, caseId, entryId, destination], values) => ({
      result: await exportLegacyRuling(database, caseId, entryId, destination, values.sha256),
    }),
  },
  create: {
    usage: 'create DATABASE NEW_DIRECTORY',
    positionals: 2,
    options: [],
    run: async ([database, destination]) => ({ result: await createArchive(database, destination) }),
  },
  'selection-withdrawal': report({
    usage: 'selection-withdrawal ARCHIVE DECISION_ID [--sha256 DIGEST]',
    positionals: 2,
    input: ([decisionId]) => id(decisionId),
    read: readArchivedSelectionWithdrawal,
    review: (report) => report.state !== 'CONFIRMED',
  }),
  'check-filed-interval': report({
    usage: 'check-filed-interval ARCHIVE DECISION_ID ATTEMPT_ID INTERVAL_ID [--sha256 DIGEST]',
    positionals: 4,
    input: ([decisionId, attemptId, intervalId]) => ({
      decisionId: id(decisionId),
      attemptId: id(attemptId),
      intervalId: id(intervalId),
    }),
    read: readArchivedIntervalAccounting,
    review: (report) => report.state !== 'NO_OVERLAP_IN_FILED_PAPERS',
  }),
  'compare-filed-readings': report({
    usage: 'compare-filed-readings ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST [--sha256 DIGEST]',
    positionals: 4,
    input: ([decisionId, entryId, sourceDigest]) => ({
      decisionId: id(decisionId),
      entryId: id(entryId),
      sourceDigest: digest(sourceDigest),
    }),
    read: readFiledReadingComparison,
    review: (report) => report.state !== 'REPORTED_VALUES_AGREE',
  }),
  'assessment-papers': report({
    usage: 'assessment-papers ARCHIVE CASE_ID SUBJECT_DIGEST [--sha256 DIGEST]',
    positionals: 3,
    input: ([caseId, subjectDigest]) => ({ caseId: id(caseId), subjectDigest: digest(subjectDigest) }),
    read: readAssessmentPapers,
  }),
  'roster-history': report({
    usage: 'roster-history ARCHIVE EVENT_ID TEAM_ID [--sha256 DIGEST]',
    positionals: 3,
    accepts: ([, , teamId]) => Boolean(teamId.trim()),
    input: ([eventId, teamId]) => ({ eventId: id(eventId), teamId }),
    read: readArchivedRosterRegister,
    review: (report) => !report.dispositions.length || report.dispositions.some((item) => item.reviewRequired),
  }),
  'eligibility-reviews': report({
    usage: 'eligibility-reviews ARCHIVE DECISION_ID ENTRY_ID [--sha256 DIGEST]',
    positionals: 3,
    input: ([decisionId, entryId]) => ({ decisionId: id(decisionId), entryId: id(entryId) }),
    read: readEligibilityReviews,
    review: (report) => !['REVIEW_CASES_FILED', 'PAPER_REVIEWS_CONFIRMED'].includes(report.state),
  }),
  'public-ruling': report({
    usage: 'public-ruling ARCHIVE DECISION_ID [--sha256 DIGEST]',
    positionals: 2,
    input: ([decisionId]) => id(decisionId),
    read: readPublicRuling,
    envelope: (manifest) => ({ archivedAt: manifest.createdAt }),
  }),
  'compare-ranking-papers': report({
    usage:
      'compare-ranking-papers ARCHIVE FILED_LIST ORIGINAL_TEAMS REVISED_TEAMS [--selection-register FILE] [--sha256 DIGEST]',
    positionals: 4,
    input: async ([list, ...teams], values) => ({
      list: await readLocalRecord(list),
      teamPapers: await Promise.all(teams.map((file) => readLocalRecord(file))),
      register:
        values['selection-register'] === undefined ? undefined : await readLocalRecord(values['selection-register']),
    }),
    read: (db, identity, { list, teamPapers, register }) =>
      compareArchivedRankingPapers(db, identity, list, teamPapers, register),
    review: selectionNeedsReview,
  }),
  'draft-selection': report({
    usage: 'draft-selection ARCHIVE PUBLICATION_ID ROUND_ID [--sha256 DIGEST]',
    positionals: 3,
    input: ([publicationId, roundId]) => ({ publicationId: id(publicationId), roundId: id(roundId) }),
    read: (db, identity, { publicationId, roundId }) => draftArchivedSelection(db, identity, publicationId, roundId),
    review: (report) => !['DRAFT', 'FILED_SELECTION'].includes(report.state),
  }),
  'check-selection': report({
    usage: 'check-selection ARCHIVE FILED_LIST.json [--sha256 DIGEST] [--check-current]',
    positionals: 2,
    input: async ([list], values) => ({ list: await readLocalRecord(list), current: values['check-current'] }),
    read: (db, identity, { list, current }) => checkArchivedSelection(db, identity, list, current),
    review: selectionNeedsReview,
  }),
  'inspect-return': {
    usage: 'inspect-return SHEET.json [--paper FILE] [--document-sha256 DIGEST]',
    positionals: 1,
    options: [],
    run: async ([sheet], values) => ({
      result: await inspectVenueReturn(sheet, values.paper, values['document-sha256']),
    }),
  },
  'inspect-result': {
    usage: 'inspect-result REPORT.html [--paper FILE] [--document-sha256 DIGEST]',
    positionals: 1,
    options: [],
    run: async ([document], values) => ({
      result: await inspectResultCopy(document, values.paper, values['document-sha256']),
    }),
  },
  'compare-rules': {
    usage: 'compare-rules ARCHIVE --publication ID --policy FILE [--sha256 DIGEST] [--document-sha256 DIGEST]',
    positionals: 1,
    options: ['sha256'],
    async run([archive], values) {
      const publicationId = id(values.publication);
      if (!values.policy) throw new Error('Supply a qualification ranking policy with --policy');
      const trialPolicy = await readLocalRecord(values.policy);
      const { manifest, report } = await inspectArchive(archive, values.sha256, (db, identity) =>
        comparePublicationRules(db, identity, publicationId, trialPolicy),
      );
      if (
        values['document-sha256'] !== undefined &&
        report.issuedDocumentDigest !== 'sha256:' + values['document-sha256']
      )
        throw new Error('Issued document differs from the independent digest');
      const { workspaceId, meetId } = manifest.metadata;
      return {
        result: { archiveSha256: manifest.file.sha256, workspaceId, meetId, ...report },
        review: report.state === 'UNRESOLVED',
      };
    },
  },
  'compare-origin': {
    usage:
      'compare-origin SENDER RECEIVER --origin NODE_ID --epoch STORE_EPOCH [--origin-key PUBLIC.pem] [--sha256 SENDER_DIGEST] [--other-sha256 RECEIVER_DIGEST]',
    positionals: 2,
    options: ['sha256'],
    async run([sender, receiver], values) {
      let publicKey;
      if (values['origin-key'] !== undefined) {
        const pem = await readLocalRecord(values['origin-key']);
        if (!pem.toString('utf8').trimStart().startsWith('-----BEGIN PUBLIC KEY-----'))
          throw new Error('Expected an origin public signing key in PEM format.');
        publicKey = createPublicKey(pem);
      }
      const result = await compareVenueOrigin(sender, receiver, {
        nodeId: values.origin,
        epoch: values.epoch,
        senderSha256: values.sha256,
        receiverSha256: values['other-sha256'],
        publicKey,
      });
      return { result, review: result.state !== 'MATCH' };
    },
  },
  'compare-case': {
    usage: 'compare-case LEFT RIGHT --case CASE_ID [--sha256 LEFT_DIGEST] [--other-sha256 RIGHT_DIGEST]',
    positionals: 2,
    options: ['sha256'],
    async run([left, right], values) {
      const caseId = id(values.case);
      const side = async (archive, sha256) => {
        const { manifest, report } = await inspectArchive(archive, sha256, (db, identity) =>
          readArchivedCase(db, identity, caseId),
        );
        return { manifest, history: report };
      };
      const leftSide = await side(left, values.sha256);
      const result = compareArchivedCases(leftSide, await side(right, values['other-sha256']), caseId);
      return { result, review: result.state !== 'MATCH' };
    },
  },
  'compare-records': {
    usage: 'compare-records ARCHIVE [--sha256 DIGEST] [--receipt FILE] [--decision FILE] [--notice FILE]',
    positionals: 1,
    options: ['sha256', 'decision', 'receipt'],
    async run([archive], values) {
      const decisions = await loadRecords(values.decision);
      const receipts = await loadRecords(values.receipt);
      const notices = await loadRecords(values.notice);
      if (!decisions.length && !receipts.length && !notices.length)
        throw new Error('Supply at least one independent receipt, decision or service notice.');
      const { manifest, report } = await inspectArchive(archive, values.sha256, (db, identity) =>
        compareRecords(db, identity, { decisions, receipts, notices }),
      );
      const { workspaceId, meetId } = manifest.metadata;
      return {
        result: { workspaceId, meetId, archiveSha256: manifest.file.sha256, archivedAt: manifest.createdAt, ...report },
        review: Object.values(report).some((rows) => rows.some((row) => row.status !== 'MATCH')),
      };
    },
  },
  verify: {
    usage:
      'verify ARCHIVE [--protocol-sha256 DIGEST] [--publication ID [--document-sha256 DIGEST]] [--compare-storage-with DATABASE] [--sha256 DIGEST] [--decision FILE] [--receipt FILE]',
    positionals: 1,
    options: ['sha256', 'decision', 'receipt'],
    async run([archive], values) {
      const decisions = await loadRecords(values.decision);
      const receipts = await loadRecords(values.receipt);
      const result = await verifyArchive(archive, {
        sha256: values.sha256,
        decisions,
        receipts,
        compareStorageWith: values['compare-storage-with'],
        publicationId: values.publication,
        documentSha256: values['document-sha256'],
      });
      return { result };
    },
  },
  restore: {
    usage:
      'restore ARCHIVE NEW_DIRECTORY [--protocol-sha256 DIGEST] [--sha256 DIGEST] [--decision FILE] [--receipt FILE]',
    positionals: 2,
    options: ['sha256', 'decision', 'receipt'],
    async run([archive, destination], values) {
      const decisions = await loadRecords(values.decision);
      const receipts = await loadRecords(values.receipt);
      return { result: await restoreArchive(archive, destination, { sha256: values.sha256, decisions, receipts }) };
    },
  },
};

const usage =
  'Usage: archive.mjs ' +
  Object.values(commands)
    .map((command) => command.usage)
    .join(' | ');

const storageSourceRequired = '--compare-storage-with requires verify and a source ledger path';

// Options that belong to particular commands, in the order they are checked before the command line itself.
// `given` tells whether the option is on the command line; `check` runs right after the option's own check.
const optionOwners = [
  {
    given: (values) => values['protocol-sha256'] !== undefined,
    commands: ['verify', 'restore'],
    message: '--protocol-sha256 requires verify or restore',
    check: (values) => requireOfficeProtocol(values['protocol-sha256']),
  },
  {
    given: (values) => values['check-current'],
    commands: ['check-selection'],
    message: '--check-current requires check-selection',
  },
  {
    given: (values) => values.notice.length,
    commands: ['compare-records'],
    message: '--notice requires compare-records',
  },
  {
    given: (values) => values['origin-key'] !== undefined,
    commands: ['compare-origin'],
    message: '--origin-key requires compare-origin',
  },
  {
    given: (values) => values.policy !== undefined,
    commands: ['compare-rules'],
    message: '--policy requires compare-rules',
  },
  {
    given: (values) => values.paper.length,
    commands: ['inspect-result', 'inspect-return'],
    message: '--paper requires inspect-result or inspect-return',
  },
  {
    given: (values) => values.publication !== undefined,
    commands: ['verify', 'compare-rules'],
    message: '--publication requires verify or compare-rules',
  },
  {
    given: (values) => values['document-sha256'] !== undefined,
    commands: ['verify', 'compare-rules', 'inspect-result', 'inspect-return'],
    message: '--document-sha256 requires verify, compare-rules, inspect-result or inspect-return',
  },
  {
    given: (values) => values['compare-storage-with'] !== undefined,
    commands: ['verify'],
    message: storageSourceRequired,
    check: (values) => {
      if (!values['compare-storage-with']) throw new Error(storageSourceRequired);
    },
  },
  {
    given: (values) => values['selection-register'] !== undefined,
    commands: ['compare-ranking-papers'],
    message: '--selection-register requires compare-ranking-papers',
  },
  {
    given: (values) => values.case !== undefined,
    commands: ['compare-case'],
    message: '--case requires compare-case',
  },
  {
    given: (values) => values['other-sha256'] !== undefined,
    commands: ['compare-case', 'compare-origin'],
    message: '--other-sha256 requires two archives',
  },
  {
    given: (values) => values.origin !== undefined || values.epoch !== undefined,
    commands: ['compare-origin'],
    message: '--origin and --epoch require compare-origin',
  },
  {
    given: (values) => values['archive-receipt'] !== undefined,
    commands: ['protect', 'protection-status'],
    message: '--archive-receipt requires protect or protection-status',
  },
  {
    given: (values) => values['storage-evidence'] !== undefined,
    commands: ['protect'],
    message: '--storage-evidence requires protect',
  },
];

/** Whether the command line has the command's positional arguments and only the options it takes. */
function fits(command, args, values) {
  const given = {
    sha256: values.sha256 !== undefined,
    decision: values.decision.length,
    receipt: values.receipt.length,
  };
  return (
    args.length === command.positionals &&
    (command.ignoresOtherOptions ||
      Object.keys(given).every((name) => !given[name] || command.options.includes(name))) &&
    (command.accepts?.(args, values) ?? true)
  );
}

/**
 * Runs one command line of the archive tool (`argv` without the Node and script paths). Returns the JSON the tool
 * prints and whether it needs review (exit code 2); a refusal throws, and an error with a `report` (a failed
 * `protect`) also prints that report.
 * @param {string[]} argv
 * @returns {Promise<{ result: any, review?: boolean }>}
 */
export async function archiveCommand(argv) {
  const {
    positionals: [name, ...args],
    values,
  } = parseArgs({
    args: argv,
    options: {
      sha256: { type: 'string' },
      origin: { type: 'string' },
      epoch: { type: 'string' },
      publication: { type: 'string' },
      'protocol-sha256': { type: 'string' },
      'selection-register': { type: 'string' },
      policy: { type: 'string' },
      paper: { type: 'string', multiple: true, default: [] },
      'document-sha256': { type: 'string' },
      case: { type: 'string' },
      'other-sha256': { type: 'string' },
      'origin-key': { type: 'string' },
      'check-current': { type: 'boolean' },
      'archive-receipt': { type: 'string' },
      'storage-evidence': { type: 'string' },
      'compare-storage-with': { type: 'string' },
      decision: { type: 'string', multiple: true, default: [] },
      receipt: { type: 'string', multiple: true, default: [] },
      notice: { type: 'string', multiple: true, default: [] },
    },
    allowPositionals: true,
  });
  for (const owner of optionOwners) {
    if (!owner.given(values)) continue;
    if (!owner.commands.includes(name)) throw new Error(owner.message);
    owner.check?.(values);
  }
  const command = Object.hasOwn(commands, name) ? commands[name] : null;
  if (!command || !fits(command, args, values)) throw new Error(usage);
  return command.run(args, values);
}

runCli(import.meta.url, async () => {
  try {
    const { result, review } = await archiveCommand(process.argv.slice(2));
    if (review) process.exitCode = 2;
    console.log(JSON.stringify(result, null, 2));
  } catch (error) {
    if (error.report) console.log(JSON.stringify(error.report, null, 2));
    throw error;
  }
});
