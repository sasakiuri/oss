// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The receipt coverage desk (src/receipt-coverage-desk.mjs) called in process: `candidate` against a real records
// office, and every action against a stub office for what it reads, sends and returns and which refusal a command
// line that fails several checks receives. The command lines themselves are pinned by command-line.test.mjs;
// desk-tools.test.mjs reads `inputs` from a real records office.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import test, { after, beforeEach } from 'node:test';

import { authorityPayloadDigest, receiptScopeKey } from '../src/procedure-validation.mjs';
import { receiptCoverageDesk } from '../src/receipt-coverage-desk.mjs';

import { startRecordsOffice } from './support/records-office.mjs';
import { sha256, startStubOffice, wireSample } from './support/stub-office.mjs';

const office = await startStubOffice();
after(() => office.close());
beforeEach(() => office.reset());

/** @param {Record<string, any>} [caps] */
const enrollment = (caps) => office.enroll('registrar', caps).file;
/** @param {any} value */
const write = (value) => office.file(randomUUID() + '.json', value);
const enoent = (/** @type {string} */ file) => ({ message: `ENOENT: no such file or directory, open '${file}'` });
const inconsistent = { message: 'The Node returned an inconsistent candidate receipt dependency.' };

test('candidate reads the receipt dependency of a scope from a records office', async (t) => {
  const { node, office: records, grant } = await startRecordsOffice(t);
  grant('candidate-preparer');
  const preparer = node.enrollment('preparer', records.principal.principalId);
  assert.deepEqual(await receiptCoverageDesk('candidate', { preparer, 'scope-id': records.scopeId }), {
    scopeId: records.scopeId,
    coverageId: null,
    dependency: null,
    blockers: ['NO_CONFIRMATION'],
  });
});

const confirmed = (/** @type {string} */ scopeId, /** @type {string} */ coverageId) => ({
  scopeId,
  coverageId,
  blockers: [],
  dependency: { kind: 'CASE_COVERAGE', id: coverageId, revision: '1', digest: sha256('coverage') },
});

test('candidate reads the dependency of a scope, or of the coverage a creation command names', async () => {
  const preparer = enrollment();
  const scopeId = randomUUID();
  const path = 'result-scopes/' + scopeId + '/receipt-coverage';
  const blocked = wireSample('CandidateReceiptInput', {
    scopeId,
    coverageId: null,
    dependency: null,
    blockers: ['NO_CONFIRMATION'],
  });
  office.reply(path, blocked);
  assert.deepEqual(await receiptCoverageDesk('candidate', { preparer, 'scope-id': scopeId }), blocked);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);

  // A creation command names the scope and the expected coverage, and wins over a scope ID.
  const cmd = office.command('CreateResultCandidate', { payload: { scopeId } });
  const { caseCoverageId } = cmd.payload;
  const expected = path + '?caseCoverageId=' + caseCoverageId;
  const ready = wireSample('CandidateReceiptInput', confirmed(scopeId, caseCoverageId));
  office.reset();
  office.reply(expected, ready);
  const command = write(cmd);
  assert.deepEqual(await receiptCoverageDesk('candidate', { preparer, command, 'scope-id': randomUUID() }), ready);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + expected]);
  // A held coverage has no dependency, so another coverage ID is accepted.
  const held = wireSample('CandidateReceiptInput', {
    scopeId,
    coverageId: randomUUID(),
    dependency: null,
    blockers: ['DESK_HELD'],
  });
  office.reply(expected, held);
  assert.deepEqual(await receiptCoverageDesk('candidate', { preparer, command }), held);

  for (const reply of [
    wireSample('CandidateReceiptInput', confirmed(scopeId, randomUUID())),
    wireSample('CandidateReceiptInput', confirmed(randomUUID(), caseCoverageId)),
  ]) {
    office.reply(expected, reply);
    await assert.rejects(receiptCoverageDesk('candidate', { preparer, command }), inconsistent);
  }
  // The mode is judged after the dependency is read.
  office.reset();
  office.reply(path, blocked);
  await assert.rejects(
    receiptCoverageDesk('candidate', { preparer: enrollment({ mode: 'RECOVERY' }), 'scope-id': scopeId }),
    inconsistent,
  );
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);

  // A command for another operation or workspace is refused before anything is read, in any mode.
  for (const other of [
    office.command('CancelJob'),
    office.command('CreateResultCandidate', { workspaceId: randomUUID() }),
  ]) {
    office.reset();
    await assert.rejects(
      receiptCoverageDesk('candidate', { preparer: enrollment({ mode: 'REPLAY' }), command: write(other) }),
      {
        message: 'Expected a CreateResultCandidate command for this enrollment.',
      },
    );
    assert.deepEqual(office.sent(), ['GET capabilities']);
  }
  await assert.rejects(receiptCoverageDesk('candidate', { preparer, 'scope-id': 'scope' }), { message: 'Invalid Id.' });
  await assert.rejects(receiptCoverageDesk('candidate', { preparer }), { message: 'Invalid Id.' });
});

test('inputs reads the receiving desks of a scope file of this meet, in any mode', async () => {
  const registrar = enrollment({ mode: 'REPLAY' });
  const value = wireSample('Scope', {
    meetId: office.meetId,
    coverage: 'EVENTS',
    eventIds: [randomUUID(), randomUUID()],
  });
  const scope = write(value);
  const key = receiptScopeKey(value);
  const path = 'receipt-coverage-inputs/' + key;
  const inputs = wireSample('ReceiptCoverageInputs', { scopeDigest: key });
  office.reply(path, inputs);
  assert.deepEqual(await receiptCoverageDesk('inputs', { registrar, scope }), inputs);
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET ' + path]);
  office.reply(path, wireSample('ReceiptCoverageInputs'));
  await assert.rejects(receiptCoverageDesk('inputs', { registrar, scope }), {
    message: 'The Node returned a different receiving scope.',
  });
  office.reset();
  await assert.rejects(receiptCoverageDesk('inputs', { registrar, scope: write(wireSample('Scope')) }), {
    message: 'Scope belongs to another meet.',
  });
  await assert.rejects(receiptCoverageDesk('inputs', { registrar, scope: write({ meetId: office.meetId }) }), {
    message: 'Invalid Scope.',
  });
  assert.deepEqual(office.sent(), ['GET capabilities', 'GET capabilities']);
  const absent = join(office.dir, 'absent-scope.json');
  await assert.rejects(receiptCoverageDesk('inputs', { registrar, scope: absent }), enoent(absent));
});

/** A coverage confirmation of this meet, with its digest. */
function confirmation(fields = {}) {
  const coverageId = randomUUID();
  const facts = {
    ...wireSample('CaseReceiptCoverage'),
    coverageId,
    scope: wireSample('Scope', { meetId: office.meetId }),
    ...fields,
  };
  delete facts.coverageDigest;
  return office.command('ConfirmReceiptCoverage', {
    targetId: coverageId,
    payload: { coverage: { ...facts, coverageDigest: authorityPayloadDigest(facts) } },
  });
}
const desk = () => wireSample('ReceiptCoverageReviewPage/properties/desks/items');

/** Replies with `record` and its review in two pages, and returns the review as the desk joins it. */
function serve(
  /** @type {any} */ record,
  mode = 'ACTIVE',
  /** @type {object} */ first = {},
  /** @type {object} */ second = {},
) {
  const path = 'resources/case-coverages/' + record.coverageId;
  const page = wireSample('ReceiptCoverageReviewPage', {
    coverageId: record.coverageId,
    coverageDigest: record.coverageDigest,
    mode,
    desks: [desk()],
    next: '1',
    ...first,
  });
  const next = path + '/review?from=1&snapshot=' + encodeURIComponent(page.snapshot);
  const last = wireSample('ReceiptCoverageReviewPage', { ...page, desks: [desk()], next: null, ...second });
  office.reply(path, record);
  office.reply(path + '/review', page);
  office.reply(next, last);
  const { snapshot: _snapshot, next: _next, ...review } = page;
  return {
    requests: ['GET ' + path, 'GET ' + path + '/review', 'GET ' + next],
    result: { record, review: { ...review, desks: [...page.desks, ...last.desks] } },
  };
}
const different = { message: 'The Node returned a different coverage record.' };

test('confirm sends the coverage confirmation and returns the confirmed record with its whole review', async () => {
  const registrar = enrollment({ supportedCommands: ['ConfirmReceiptCoverage'] });
  const cmd = confirmation();
  const command = write(cmd);
  const { coverage } = cmd.payload;
  office.accept('ConfirmReceiptCoverage', 'case-coverages');
  const { requests, result } = serve(coverage);
  assert.deepEqual(await receiptCoverageDesk('confirm', { registrar, command }), result);
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands ConfirmReceiptCoverage', ...requests]);
  assert.deepEqual(office.commands(), [cmd]);

  // The Node must return the confirmed coverage: its digest, identity, meet and a review of the same mode.
  const facts = { ...coverage };
  delete facts.coverageDigest;
  const recorded = (/** @type {object} */ fields) => {
    const value = { ...facts, ...fields };
    return { ...value, coverageDigest: authorityPayloadDigest(value) };
  };
  for (const [record, first] of [
    [{ ...coverage, coverageDigest: sha256('another digest') }, {}],
    [recorded({ unknownChannels: ['Paper annex'] }), {}],
    [coverage, { coverageId: randomUUID() }],
    [coverage, { coverageDigest: sha256('another review') }],
    [coverage, { mode: 'RECOVERY' }],
  ]) {
    // Only the first page differs; the next page names the coverage read.
    serve(record, 'ACTIVE', first, { coverageId: coverage.coverageId });
    await assert.rejects(receiptCoverageDesk('confirm', { registrar, command }), different);
  }
  // Another coverage ID in the record is refused too.
  const moved = recorded({ coverageId: randomUUID() });
  serve(coverage);
  office.reply('resources/case-coverages/' + coverage.coverageId, moved);
  await assert.rejects(receiptCoverageDesk('confirm', { registrar, command }), different);

  // The review continues from the desks read so far within one snapshot.
  for (const [first, second, message] of [
    [{ next: '2' }, {}, 'Invalid coverage continuation.'],
    [{}, { snapshot: sha256('another snapshot') }, 'The coverage review changed during reading.'],
    [{}, { coverageId: randomUUID() }, 'The coverage review changed during reading.'],
  ]) {
    serve(coverage, 'ACTIVE', first, second);
    await assert.rejects(receiptCoverageDesk('confirm', { registrar, command }), { message });
  }
  // A review holds at most 256 desks (16 pages of 16): a continuation after them is refused.
  const sixteen = () => Array.from({ length: 16 }, desk);
  const reviewPath = 'resources/case-coverages/' + coverage.coverageId + '/review';
  const head = wireSample('ReceiptCoverageReviewPage', {
    coverageId: coverage.coverageId,
    coverageDigest: coverage.coverageDigest,
    mode: 'ACTIVE',
    desks: sixteen(),
    next: '16',
  });
  const from = (/** @type {number} */ offset) =>
    `${reviewPath}?from=${offset}&snapshot=${encodeURIComponent(head.snapshot)}`;
  office.reset();
  office.accept('ConfirmReceiptCoverage', 'case-coverages');
  office.reply('resources/case-coverages/' + coverage.coverageId, coverage);
  office.reply(reviewPath, head);
  for (let offset = 16; offset < 256; offset += 16)
    office.reply(from(offset), { ...head, desks: sixteen(), next: String(offset + 16) });
  await assert.rejects(receiptCoverageDesk('confirm', { registrar, command }), {
    message: 'Invalid coverage continuation.',
  });
  assert.deepEqual(office.sent().slice(-2), ['GET ' + from(224), 'GET ' + from(240)]);
});

test('confirm checks the confirmation and mode before sending, but not the enrollment’s commands', async () => {
  const refusal = { message: 'Expected a receipt coverage confirmation for this active enrollment.' };
  const supportedCommands = ['ConfirmReceiptCoverage'];
  const cmd = confirmation();
  for (const [caps, other] of [
    [{ mode: 'RECOVERY', supportedCommands }, cmd],
    [{ supportedCommands }, office.command('CancelJob')],
    [{ supportedCommands }, { ...confirmation(), workspaceId: randomUUID() }],
    [{ supportedCommands }, confirmation({ scope: wireSample('Scope') })],
    [{ supportedCommands }, { ...cmd, targetId: randomUUID() }],
    [{ mode: 'REPLAY' }, office.command('CancelJob')],
  ]) {
    office.reset();
    await assert.rejects(
      receiptCoverageDesk('confirm', { registrar: enrollment(caps), command: write(other) }),
      refusal,
    );
    assert.deepEqual(office.sent(), ['GET capabilities']);
  }
  // An enrollment that does not offer the confirmation still sends it, and the Node refuses it.
  office.reset();
  await assert.rejects(receiptCoverageDesk('confirm', { registrar: enrollment(), command: write(cmd) }), {
    message: 'Node declined the request (HTTP 503, CAPABILITY_UNAVAILABLE).',
  });
  assert.deepEqual(office.sent(), ['GET capabilities', 'POST commands ConfirmReceiptCoverage']);
  const absent = join(office.dir, 'absent-command.json');
  await assert.rejects(
    receiptCoverageDesk('confirm', { registrar: enrollment({ mode: 'RECOVERY' }), command: absent }),
    enoent(absent),
  );
});

test('review reads a confirmed coverage in any mode, with a review of that mode', async () => {
  const registrar = enrollment({ mode: 'RECOVERY' });
  // Any self-consistent coverage of this meet is accepted.
  const { coverage } = confirmation().payload;
  const { requests, result } = serve(coverage, 'RECOVERY');
  assert.deepEqual(await receiptCoverageDesk('review', { registrar, coverage: coverage.coverageId }), result);
  assert.deepEqual(office.sent(), ['GET capabilities', ...requests]);
  // Without a confirmation to compare, the record is still checked for its digest, meet and review mode.
  const { coverageDigest: _digest, ...facts } = coverage;
  const elsewhere = { ...facts, scope: wireSample('Scope') };
  for (const [record, mode] of [
    [coverage, 'ACTIVE'],
    [{ ...coverage, coverageDigest: sha256('another digest') }, 'RECOVERY'],
    [{ ...elsewhere, coverageDigest: authorityPayloadDigest(elsewhere) }, 'RECOVERY'],
  ]) {
    serve(record, mode);
    await assert.rejects(receiptCoverageDesk('review', { registrar, coverage: coverage.coverageId }), different);
  }
  office.reset();
  await assert.rejects(receiptCoverageDesk('review', { registrar, coverage: 'coverage' }), { message: 'Invalid Id.' });
  assert.deepEqual(office.sent(), ['GET capabilities']);
});

test('an action the command line does not offer is refused after the enrollment is read', async () => {
  // The command line refuses unknown actions first; called directly, the desk opens the registrar enrollment.
  await assert.rejects(receiptCoverageDesk('unknown', { registrar: enrollment() }), {
    message: 'Use inputs, confirm or review.',
  });
  assert.deepEqual(office.sent(), ['GET capabilities']);
});
