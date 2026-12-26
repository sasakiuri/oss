// SPDX-License-Identifier: Apache-2.0
// Smoke tests for the command-line desks and the publication status display that no other test loads.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { startBookStatusDisplay } from '../src/book-status-display.mjs';
import { receiptScopeKey } from '../src/procedure-validation.mjs';
import { receiptCoverageDesk } from '../src/receipt-coverage-desk.mjs';
import { scheduleDesk } from '../src/schedule-desk.mjs';
import { venueResultsDesk } from '../src/venue-results-desk.mjs';

import { startRecordsOffice } from './support/records-office.mjs';
import { testDirectory } from './support/work-dir.mjs';

const tool = (name) => fileURLToPath(new URL('../src/' + name, import.meta.url));
const run = (name, ...args) => spawnSync(process.execPath, [tool(name), ...args], { encoding: 'utf8' });

test('each desk tool rejects an incomplete command line with its usage', () => {
  for (const [name, usage] of [
    ['book-status-display.mjs', /Usage: book-status-display\.mjs CONFIG\.json/],
    ['receipt-coverage-desk.mjs', /Use --registrar FILE with inputs --scope FILE/],
    ['schedule-desk.mjs', /Choose attach, file, show, collection or hall-return/],
    ['venue-recovery.mjs', /Use restore --config FILE --peer ID/],
    ['venue-results-desk.mjs', /Use --enrollment FILE with attach-source/],
  ]) {
    const result = run(name);
    assert.equal(result.status, 1, name);
    assert.match(result.stderr, usage);
  }
  // The offline tools name every action they take, and a missing ledger path is a usage error.
  for (const [name, args, usage] of [
    ['score-replay.mjs', [], 'Use import DIRECTORY ARCHIVE, submit DIRECTORY FILE, view DIRECTORY or serve DIRECTORY.'],
    ['exhibition-timing.mjs', [], 'Use exhibition-timing.mjs LEDGER.'],
    ['exhibition-timing.mjs', ['a.sqlite', 'b.sqlite'], 'Use exhibition-timing.mjs LEDGER.'],
  ]) {
    const result = run(name, ...args);
    assert.equal(result.status, 1, name);
    assert.equal(result.stderr.trim(), usage);
  }
  // An action named like an object property is an unknown action.
  const property = run('schedule-desk.mjs', 'toString', '--enrollment', 'missing.json');
  assert.equal(property.status, 1);
  assert.match(property.stderr, /^Use attach with --enrollment, --command and --file/);
});

test('the publication status display serves a browser module and needs exactly one publication source', (t) => {
  assert.equal(spawnSync(process.execPath, ['--check', tool('book-status-reader.mjs')]).status, 0);
  const config = join(testDirectory(t, 'display'), 'display.json');
  for (const sources of [{}, { directorPublicationSource: {}, publicationReader: 'reader.json' }]) {
    writeFileSync(config, JSON.stringify({ publicationId: '00000000-0000-4000-8000-000000000001', ...sources }));
    assert.throws(() => startBookStatusDisplay(config), /Configure one publication source/);
  }
});

test('the desks read a records office through their enrollments', async (t) => {
  const { node, office, grant } = await startRecordsOffice(t);
  const enrollment = node.enrollment('desk', office.principal.principalId);
  const scope = join(node.dir, 'scope.json');
  writeFileSync(scope, JSON.stringify(office.scope));

  grant('authority-registrar');
  const inputs = await receiptCoverageDesk('inputs', { registrar: enrollment, scope });
  assert.equal(inputs.scopeDigest, receiptScopeKey(office.scope));

  grant('schedule-organizer');
  const { runId } = node.config.scheduledRuns[0].run;
  const collection = await scheduleDesk('collection', { enrollment, run: runId });
  assert.equal(collection.runId, runId);
  assert.equal(collection.planDigest, node.config.scheduledRuns[0].collectionPlan.planDigest);
  assert.equal(collection.state, 'REQUIRED_SOURCE_UNOBSERVED');

  grant('venue-result-submitter');
  const status = await venueResultsDesk('status', { enrollment, 'scope-id': office.scopeId });
  assert.equal(status.scopeId, office.scopeId);

  const recovery = run('venue-recovery.mjs', 'confirm', '--config', node.filename, '--peer', 'x', '--receipt', scope);
  assert.equal(recovery.status, 1);
  assert.match(recovery.stderr, /Specify the enrolled records Node configuration/);
});
