// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { readAction, runCli } from './app/cli.mjs';
import {
  checkEnrollment,
  openOfficeClient,
  readLocalRecord,
  readReviewedCommand,
  reviewedFor,
} from './client/office-client.mjs';
import { authorityPayloadDigest, receiptScopeKey } from './procedure-validation.mjs';
import { validateRecord } from './wire.mjs';

/**
 * @typedef {object} Desk An opened office client and its checked capabilities.
 * @property {Awaited<ReturnType<typeof openOfficeClient>>} client
 * @property {any} caps
 */

/** A coverage record with its complete review, read page by page from one snapshot. */
async function readCoverage({ client, caps }, coverageId, expectedDigest) {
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

/**
 * The desk's actions: the enrollment option each opens, the options it takes and what it does.
 * @type {Record<string, { enrollment: string, options: string[], run: (desk: Desk, options: any) => Promise<any> }>}
 */
const actions = {
  inputs: {
    enrollment: 'registrar',
    options: ['registrar', 'scope'],
    async run({ client }, options) {
      const scope = validateRecord('Scope', parseWireJson(await readLocalRecord(options.scope)));
      if (scope.meetId !== client.meetId) throw new Error('Scope belongs to another meet.');
      const key = receiptScopeKey(scope);
      const result = validateRecord('ReceiptCoverageInputs', await client.exchange('receipt-coverage-inputs/' + key));
      if (result.scopeDigest !== key) throw new Error('The Node returned a different receiving scope.');
      return result;
    },
  },
  confirm: {
    enrollment: 'registrar',
    options: ['registrar', 'command'],
    async run(desk, options) {
      const { client, caps } = desk;
      const cmd = await readReviewedCommand(options.command);
      if (
        caps.mode !== 'ACTIVE' ||
        !reviewedFor(client, cmd, ['ConfirmReceiptCoverage']) ||
        cmd.payload.coverage.scope.meetId !== client.meetId ||
        cmd.targetId !== cmd.payload.coverage.coverageId
      )
        throw new Error('Expected a receipt coverage confirmation for this active enrollment.');
      const coverageId = await client.command(cmd, 'case-coverages', cmd.targetId);
      return readCoverage(desk, coverageId, cmd.payload.coverage.coverageDigest);
    },
  },
  review: {
    enrollment: 'registrar',
    options: ['registrar', 'coverage'],
    run: (desk, options) => readCoverage(desk, validateRecord('Id', options.coverage)),
  },
  candidate: {
    enrollment: 'preparer',
    options: ['preparer', 'scope-id|command'],
    async run({ client, caps }, options) {
      let scopeId = options['scope-id'];
      let expectedId;
      if (options.command) {
        const cmd = await readReviewedCommand(options.command);
        if (!reviewedFor(client, cmd, ['CreateResultCandidate']))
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
    },
  },
};

export async function receiptCoverageDesk(action, options) {
  const known = Object.hasOwn(actions, action) ? actions[action] : null;
  const client = await openOfficeClient(options[known?.enrollment ?? 'registrar']);
  const caps = await checkEnrollment(client);
  // The command line names one of the actions.
  if (!known) throw new Error('Use inputs, confirm or review.');
  return known.run({ client, caps }, options);
}

runCli(import.meta.main, async () => {
  const { action, values } = readAction(
    Object.fromEntries(Object.entries(actions).map(([name, { options }]) => [name, options])),
    'Use --registrar FILE with inputs --scope FILE, confirm --command FILE, or review --coverage ID. For candidate use --preparer FILE with --scope-id ID or --command FILE.',
  );
  const result = await receiptCoverageDesk(action, values);
  console.log(JSON.stringify(result, null, 2));
  if (action === 'candidate' && result.blockers.length) process.exitCode = 2;
});
