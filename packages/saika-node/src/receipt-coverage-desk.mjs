// SPDX-License-Identifier: MIT
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { authorityPayloadDigest, receiptScopeKey } from './procedure-validation.mjs';
import { readCommand, validateRecord } from './wire.mjs';

export async function receiptCoverageDesk(action, options) {
  const client = await openOfficeClient(action === 'candidate' ? options.preparer : options.registrar);
  const caps = await checkEnrollment(client);
  if (action === 'candidate') {
    let scopeId = options['scope-id'];
    let expectedId;
    if (options.command) {
      const cmd = readCommand(await readLocalRecord(options.command));
      if (cmd.operation !== 'CreateResultCandidate' || cmd.workspaceId !== client.workspaceId)
        throw new Error('Expected a CreateResultCandidate command for this enrollment.');
      scopeId = cmd.payload.scopeId;
      expectedId = cmd.payload.caseCoverageId;
    }
    validateRecord('Id', scopeId);
    const url = 'result-scopes/' + scopeId + '/receipt-coverage';
    const suffix = expectedId ? '?' + new URLSearchParams({ caseCoverageId: expectedId }) : '';
    const input = validateRecord('CandidateReceiptInput', await client.exchange(url + suffix));
    if (
      caps.mode !== 'ACTIVE' ||
      input.scopeId !== scopeId ||
      (input.dependency && expectedId && expectedId !== input.coverageId)
    )
      throw new Error('The Node returned an inconsistent candidate receipt dependency.');
    return input;
  }
  if (action === 'inputs') {
    const scope = validateRecord('Scope', parseWireJson(await readLocalRecord(options.scope)));
    if (scope.meetId !== client.meetId) throw new Error('Scope belongs to another meet.');
    const key = receiptScopeKey(scope);
    const result = validateRecord('ReceiptCoverageInputs', await client.exchange('receipt-coverage-inputs/' + key));
    if (result.scopeDigest !== key) throw new Error('The Node returned a different receiving scope.');
    return result;
  }
  let coverageId, expectedDigest;
  if (action === 'confirm') {
    const cmd = readCommand(await readLocalRecord(options.command));
    if (
      caps.mode !== 'ACTIVE' ||
      cmd.operation !== 'ConfirmReceiptCoverage' ||
      cmd.workspaceId !== client.workspaceId ||
      cmd.payload.coverage.scope.meetId !== client.meetId ||
      cmd.targetId !== cmd.payload.coverage.coverageId
    )
      throw new Error('Expected a receipt coverage confirmation for this active enrollment.');
    expectedDigest = cmd.payload.coverage.coverageDigest;
    coverageId = await client.command(cmd, 'case-coverages', cmd.targetId);
  } else if (action === 'review') coverageId = validateRecord('Id', options.coverage);
  else throw new Error('Use inputs, confirm or review.');
  const path = 'resources/case-coverages/' + coverageId;
  const record = validateRecord('CaseReceiptCoverage', await client.exchange(path));
  let page = validateRecord('ReceiptCoverageReviewPage', await client.exchange(path + '/review'));
  const { snapshot, next: _next, ...review } = page;
  while (page.next !== null) {
    if (page.next !== String(review.desks.length) || review.desks.length >= 256)
      throw new Error('Invalid coverage continuation.');
    page = validateRecord(
      'ReceiptCoverageReviewPage',
      await client.exchange(path + '/review?' + new URLSearchParams({ from: page.next, snapshot })),
    );
    if (page.snapshot !== snapshot || page.coverageId !== coverageId)
      throw new Error('The coverage review changed during reading.');
    review.desks.push(...page.desks);
  }
  const { coverageDigest, ...facts } = record;
  if (
    authorityPayloadDigest(facts) !== coverageDigest ||
    (expectedDigest && coverageDigest !== expectedDigest) ||
    record.coverageId !== coverageId ||
    record.scope.meetId !== client.meetId ||
    review.coverageId !== coverageId ||
    review.coverageDigest !== record.coverageDigest ||
    review.mode !== caps.mode
  )
    throw new Error('The Node returned a different coverage record.');
  return { record, review };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const { values, positionals } = parseArgs({
      allowPositionals: true,
      options: Object.fromEntries(
        ['registrar', 'scope', 'command', 'coverage', 'preparer', 'scope-id'].map((k) => [k, { type: 'string' }]),
      ),
    });
    const [action] = positionals;
    const candidate = action === 'candidate';
    const selected = {
      inputs: 'scope',
      confirm: 'command',
      review: 'coverage',
      candidate: values.command ? 'command' : 'scope-id',
    }[action];
    if (
      positionals.length !== 1 ||
      !selected ||
      !values[candidate ? 'preparer' : 'registrar'] ||
      !values[selected] ||
      Object.keys(values).length !== 2
    )
      throw new Error(
        'Use --registrar FILE with inputs --scope FILE, confirm --command FILE, or review --coverage ID. For candidate use --preparer FILE with --scope-id ID or --command FILE.',
      );
    const result = await receiptCoverageDesk(action, values);
    console.log(JSON.stringify(result, null, 2));
    if (candidate && result.blockers.length) process.exitCode = 2;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
