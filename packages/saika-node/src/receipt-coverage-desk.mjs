// SPDX-License-Identifier: MIT
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { checkEnrollment, openOfficeClient, readLocalRecord } from './office-client.mjs';
import { authorityPayloadDigest, receiptScopeKey } from './procedure-validation.mjs';
import { readCommand, validateRecord } from './wire.mjs';

export async function receiptCoverageDesk(action, options) {
  const client = await openOfficeClient(options.registrar);
  const caps = await checkEnrollment(client);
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
  const { snapshot, next, ...review } = page;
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
      options: Object.fromEntries(['registrar', 'scope', 'command', 'coverage'].map((k) => [k, { type: 'string' }])),
    });
    const selected = { inputs: 'scope', confirm: 'command', review: 'coverage' }[positionals[0]];
    if (
      positionals.length !== 1 ||
      !selected ||
      !values.registrar ||
      !values[selected] ||
      Object.keys(values).length !== 2
    )
      throw new Error(
        'Use --registrar FILE with inputs --scope FILE, confirm --command FILE, or review --coverage ID.',
      );
    console.log(JSON.stringify(await receiptCoverageDesk(positionals[0], values), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
