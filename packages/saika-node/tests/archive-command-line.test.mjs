// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The command line of `archive.mjs` as an operator meets it: the usage line, which command each option belongs
// to, the order in which these checks fail and the positional arguments each command takes. Each command's
// output on a real archive is pinned by the archive-*-cli and archive-publication tests. The lines run in this
// process through the tool's command table; one test runs the entry point itself for its printing and exit codes.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NodeStore } from '../src/app/node-store.mjs';

import { archiveLedger, runArchive } from './support/archive-cli.mjs';
import { testDirectory } from './support/work-dir.mjs';

const cli = fileURLToPath(new URL('../src/archive.mjs', import.meta.url));

const usage =
  'Usage: archive.mjs export-observation-assessment ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST NEW_DIRECTORY --sha256 LEDGER_SHA256 | inspect-collection ARCHIVE CASE_ID PLAN_DIGEST [--sha256 DIGEST] | protect DATABASE ARCHIVE_ROOT --storage-evidence FILE --archive-receipt RECEIPT_DIRECTORY | protection-status ARCHIVE_ROOT --archive-receipt RECEIPT_DIRECTORY | protocol-info | export-legacy-ruling LEGACY_DATABASE CASE_ID ENTRY_ID NEW_DIRECTORY --sha256 DIGEST | create DATABASE NEW_DIRECTORY | selection-withdrawal ARCHIVE DECISION_ID [--sha256 DIGEST] | check-filed-interval ARCHIVE DECISION_ID ATTEMPT_ID INTERVAL_ID [--sha256 DIGEST] | compare-filed-readings ARCHIVE DECISION_ID ENTRY_ID SOURCE_DIGEST [--sha256 DIGEST] | assessment-papers ARCHIVE CASE_ID SUBJECT_DIGEST [--sha256 DIGEST] | roster-history ARCHIVE EVENT_ID TEAM_ID [--sha256 DIGEST] | eligibility-reviews ARCHIVE DECISION_ID ENTRY_ID [--sha256 DIGEST] | public-ruling ARCHIVE DECISION_ID [--sha256 DIGEST] | compare-ranking-papers ARCHIVE FILED_LIST ORIGINAL_TEAMS REVISED_TEAMS [--selection-register FILE] [--sha256 DIGEST] | draft-selection ARCHIVE PUBLICATION_ID ROUND_ID [--sha256 DIGEST] | check-selection ARCHIVE FILED_LIST.json [--sha256 DIGEST] [--check-current] | inspect-return SHEET.json [--paper FILE] [--document-sha256 DIGEST] | inspect-result REPORT.html [--paper FILE] [--document-sha256 DIGEST] | compare-rules ARCHIVE --publication ID --policy FILE [--sha256 DIGEST] [--document-sha256 DIGEST] | compare-origin SENDER RECEIVER --origin NODE_ID --epoch STORE_EPOCH [--origin-key PUBLIC.pem] [--sha256 SENDER_DIGEST] [--other-sha256 RECEIVER_DIGEST] | compare-case LEFT RIGHT --case CASE_ID [--sha256 LEFT_DIGEST] [--other-sha256 RIGHT_DIGEST] | compare-records ARCHIVE [--sha256 DIGEST] [--receipt FILE] [--decision FILE] [--notice FILE] | verify ARCHIVE [--protocol-sha256 DIGEST] [--publication ID [--document-sha256 DIGEST]] [--compare-storage-with DATABASE] [--sha256 DIGEST] [--decision FILE] [--receipt FILE] | restore ARCHIVE NEW_DIRECTORY [--protocol-sha256 DIGEST] [--sha256 DIGEST] [--decision FILE] [--receipt FILE]';

/** Runs the tool's entry point and returns its exit status, standard output and the message on stderr. */
async function spawnArchive(/** @type {string[]} */ args) {
  const child = spawn(process.execPath, ['--no-warnings', cli, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
  let stdout = '',
    stderr = '';
  child.stdout.setEncoding('utf8').on('data', (chunk) => (stdout += chunk));
  child.stderr.setEncoding('utf8').on('data', (chunk) => (stderr += chunk));
  const [status] = await once(child, 'close');
  return { status, stdout, stderr: stderr.trim() };
}

/** Asserts that every line is refused with exit 1, no output and exactly `message`. */
async function refuses(/** @type {[string[], string][]} */ lines) {
  const runs = await Promise.all(lines.map(([args]) => runArchive(...args)));
  runs.forEach((result, index) => {
    const [args, message] = lines[index];
    const line = args.join(' ');
    assert.equal(result.status, 1, line);
    assert.equal(result.stdout, '', line);
    assert.equal(result.stderr, message, line);
  });
}

const id = '00000000-0000-4000-8000-000000000000';
const digest = 'sha256:' + '0'.repeat(64);

test('each option names the commands that take it, checked in a fixed order before the command line', async () => {
  await refuses([
    [['create', 'DB', 'NEW', '--protocol-sha256', '0'.repeat(64)], '--protocol-sha256 requires verify or restore'],
    [['verify', 'A', '--check-current'], '--check-current requires check-selection'],
    [['verify', 'A', '--notice', 'N'], '--notice requires compare-records'],
    [['verify', 'A', '--origin-key', 'K'], '--origin-key requires compare-origin'],
    [['verify', 'A', '--policy', 'P'], '--policy requires compare-rules'],
    [['verify', 'A', '--paper', 'P'], '--paper requires inspect-result or inspect-return'],
    [['compare-records', 'A', '--publication', id], '--publication requires verify or compare-rules'],
    [
      ['compare-records', 'A', '--document-sha256', '0'.repeat(64)],
      '--document-sha256 requires verify, compare-rules, inspect-result or inspect-return',
    ],
    [
      ['restore', 'A', 'B', '--compare-storage-with', 'DB'],
      '--compare-storage-with requires verify and a source ledger path',
    ],
    [['verify', 'A', '--compare-storage-with', ''], '--compare-storage-with requires verify and a source ledger path'],
    [
      ['check-selection', 'A', 'L', '--selection-register', 'R'],
      '--selection-register requires compare-ranking-papers',
    ],
    [['verify', 'A', '--case', id], '--case requires compare-case'],
    [['verify', 'A', '--other-sha256', '0'.repeat(64)], '--other-sha256 requires two archives'],
    [['compare-case', 'A', 'B', '--origin', id], '--origin and --epoch require compare-origin'],
    [['compare-case', 'A', 'B', '--epoch', id], '--origin and --epoch require compare-origin'],
    [
      ['protect', 'DB', 'ROOT', '--archive-receipt', 'R', '--storage-evidence', 'E', '--case', id],
      '--case requires compare-case',
    ],
    [['verify', 'A', '--archive-receipt', 'R'], '--archive-receipt requires protect or protection-status'],
    [['protection-status', 'ROOT', '--storage-evidence', 'E'], '--storage-evidence requires protect'],
    // The first misplaced option in this order is reported, whatever the order on the command line.
    [
      ['create', 'DB', 'NEW', '--storage-evidence', 'E', '--policy', 'P', '--check-current'],
      '--check-current requires check-selection',
    ],
    [['verify', 'A', '--case', id, '--paper', 'P'], '--paper requires inspect-result or inspect-return'],
    // An approved protocol is checked before any other option.
    [
      ['verify', 'A', '--protocol-sha256', 'not a digest', '--policy', 'P'],
      'Expected the approved office protocol SHA-256.',
    ],
    [
      ['restore', 'A', 'B', '--protocol-sha256', '0'.repeat(64)],
      'The installed office protocol differs from the approved SHA-256.',
    ],
  ]);
});

test('the option parser refuses unknown options and options without a value', async () => {
  const runs = await Promise.all([runArchive('verify', 'A', '--unknown'), runArchive('verify', 'A', '--sha256')]);
  assert.deepEqual(
    runs.map((result) => result.status),
    [1, 1],
  );
  assert.match(runs[0].stderr, /^Unknown option '--unknown'/);
  assert.match(runs[1].stderr, /^Option '--sha256 <value>' argument missing/);
});

test('a command with other positional arguments or options it does not take prints the usage', async () => {
  const lines = [
    [],
    ['unknown', 'A'],
    ['protocol-info', '--sha256', '0'.repeat(64)],
    ['protocol-info', 'A'],
    ['create', 'DB'],
    ['create', 'DB', 'NEW', '--sha256', '0'.repeat(64)],
    ['create', 'DB', 'NEW', '--decision', 'D'],
    ['verify'],
    ['verify', 'A', 'B'],
    ['compare-records'],
    ['restore', 'A'],
    ['protect', 'DB', 'ROOT', '--archive-receipt', 'R'],
    ['protect', 'DB', 'ROOT', '--archive-receipt', '', '--storage-evidence', 'E'],
    ['protect', 'DB', '--archive-receipt', 'R', '--storage-evidence', 'E'],
    ['protection-status', 'ROOT'],
    ['protection-status', 'ROOT', 'OTHER', '--archive-receipt', 'R'],
    ['export-legacy-ruling', 'DB', id, id],
    ['export-legacy-ruling', 'DB', id, id, 'NEW', '--receipt', 'R'],
    ['inspect-result', 'R.html', 'S.json'],
    ['inspect-result', 'R.html', '--sha256', '0'.repeat(64)],
    ['inspect-return', 'S.json', '--decision', 'D'],
    ['draft-selection', 'A', id],
    ['draft-selection', 'A', id, id, '--receipt', 'R'],
    ['check-selection', 'A'],
    ['check-selection', 'A', 'L', 'X'],
    ['compare-ranking-papers', 'A', 'L', 'T'],
    ['selection-withdrawal', 'A'],
    ['selection-withdrawal', 'A', id, '--decision', 'D'],
    ['roster-history', 'A', id],
    ['roster-history', 'A', id, ' '],
    ['eligibility-reviews', 'A', id],
    ['inspect-collection', 'A', id],
    ['check-filed-interval', 'A', id, id],
    ['export-observation-assessment', 'A', id, id, digest],
    ['compare-filed-readings', 'A', id, id],
    ['assessment-papers', 'A', id],
    ['public-ruling', 'A'],
    ['public-ruling', 'A', id, '--receipt', 'R'],
    ['compare-rules'],
    ['compare-rules', 'A', '--publication', id, '--policy', 'P', '--decision', 'D'],
    ['compare-origin', 'A'],
    ['compare-origin', 'A', 'B', '--receipt', 'R'],
    ['compare-case', 'A'],
    ['compare-case', 'A', 'B', '--decision', 'D'],
  ];
  await refuses(lines.map((args) => [args, usage]));
});

test('arguments are validated in order before the archive is opened', async () => {
  await refuses([
    [['draft-selection', 'MISSING', 'not-an-id', id], 'Invalid Id.'],
    [['inspect-collection', 'MISSING', id, 'not a digest'], 'Invalid Digest.'],
    [['compare-rules', 'MISSING', '--policy', 'P'], 'Invalid Id.'],
    [['compare-rules', 'MISSING', '--publication', id], 'Supply a qualification ranking policy with --policy'],
    [['compare-case', 'A', 'B'], 'Invalid Id.'],
    [
      ['export-observation-assessment', 'A', id, id, digest, 'NEW'],
      'Supply the independently recorded SHA-256 of the closed archive.',
    ],
    [
      ['export-legacy-ruling', 'DB', id, id, 'NEW'],
      'Supply the independently recorded SHA-256 of the closed legacy database.',
    ],
    [['compare-records', 'A'], 'Supply at least one independent receipt, decision or service notice.'],
    [['verify', 'A', '--publication', 'not-an-id'], 'Invalid Id.'],
    [
      ['verify', 'A', '--document-sha256', '0'.repeat(64)],
      'Expected a publication ID and a SHA-256 digest for the issued document',
    ],
    [['verify', 'A', '--sha256', ''], 'Invalid expected archive digest'],
  ]);
});

test('protection-status ignores a digest and independent records it does not read', async (t) => {
  const dir = testDirectory(t, 'archive-command-line');
  const [root, receipts] = [join(dir, 'backup'), join(dir, 'receipts')];
  mkdirSync(root);
  mkdirSync(receipts);
  const plain = await runArchive('protection-status', root, '--archive-receipt', receipts);
  assert.equal(plain.status, 0, plain.stderr);
  const extra = ['--sha256', '0'.repeat(64), '--decision', 'D', '--receipt', 'R'];
  const ignored = await runArchive('protection-status', root, '--archive-receipt', receipts, ...extra);
  assert.equal(ignored.status, 0, ignored.stderr);
  const { measuredAt: _a, ...expected } = JSON.parse(plain.stdout);
  const { measuredAt: _b, ...actual } = JSON.parse(ignored.stdout);
  assert.deepEqual(actual, expected);
});

test('the entry point prints the result as JSON and exits 0, 2 for a review or 1 with the refusal on stderr', async (t) => {
  const dir = testDirectory(t, 'archive-entry-point');
  const [root, receipts] = [join(dir, 'backup'), join(dir, 'receipts')];
  mkdirSync(root);
  mkdirSync(receipts);
  const config = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    mode: 'ACTIVE',
    database: join(dir, 'ledger.db'),
    blobQuotaBytes: 1024,
  };
  new NodeStore(config).close();
  const archive = await archiveLedger(config.database, dir);
  const lines = [
    [],
    ['protection-status', root, '--archive-receipt', receipts],
    // An empty roster register needs review.
    ['roster-history', archive.path, randomUUID(), 'Team West', '--sha256', archive.sha256],
  ];
  const runs = await Promise.all(lines.map((args) => spawnArchive(args)));
  assert.deepEqual(
    runs.map((result) => result.status),
    [1, 0, 2],
  );
  assert.deepEqual(runs[0], { status: 1, stdout: '', stderr: usage });
  // The in-process runs of the other tests see exactly what the entry point prints.
  for (const [index, result] of runs.entries()) {
    const { output: _, ...inProcess } = await runArchive(...lines[index]);
    assert.deepEqual(result, inProcess, lines[index].join(' '));
  }
});

test('independent records are read as bounded regular files before the archive is opened', async (t) => {
  const dir = testDirectory(t, 'archive-records');
  const large = join(dir, 'large.json');
  writeFileSync(large, JSON.stringify({ padding: 'x'.repeat(256 * 1024) }));
  const folder = join(dir, 'folder.json');
  mkdirSync(folder);
  for (const command of [
    ['verify', 'MISSING'],
    ['restore', 'MISSING', join(dir, 'restored')],
    ['compare-records', 'MISSING'],
  ]) {
    for (const option of ['--decision', '--receipt', ...(command[0] === 'compare-records' ? ['--notice'] : [])]) {
      assert.deepEqual(await runArchive(...command, option, large), {
        status: 1,
        output: null,
        stdout: '',
        stderr: 'The local JSON file exceeds the wire size limit.',
      });
      assert.equal((await runArchive(...command, option, folder)).stderr, 'Expected a local JSON file.');
    }
  }
});
