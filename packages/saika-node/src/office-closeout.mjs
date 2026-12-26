// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { createPrivateKey, createPublicKey } from 'node:crypto';
import { parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { runCli } from './app/cli.mjs';
import { readLocalRecord } from './client/office-client.mjs';
import { inspectMeetDispositions, inspectOfficeCloseout } from './records/archive/archive-office-closeout.mjs';
import { signOfficeCloseout, verifyOfficeCloseout } from './records/office/office-closeout-statement.mjs';

runCli(import.meta.main, async () => {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      .../** @type {Record<'archive' | 'sha256' | 'key' | 'statement', { type: 'string' }>} */ (
        Object.fromEntries(['archive', 'sha256', 'key', 'statement'].map((k) => [k, { type: 'string' }]))
      ),
      original: { type: 'string', multiple: true },
      'field-register': { type: 'string' },
      'for-meet': { type: 'boolean' },
      disposition: { type: 'string', multiple: true },
      'dispositions-file': { type: 'string' },
    },
  });
  const [action] = positionals;
  if (
    positionals.length !== 1 ||
    !['sign', 'verify', 'handovers'].includes(action) ||
    !values.archive ||
    (action !== 'handovers' && !values.key) ||
    ((values.disposition || values['dispositions-file']) && action !== 'handovers' && !values['for-meet']) ||
    (values.disposition && values['dispositions-file']) ||
    !/^[0-9a-f]{64}$/.test(values.sha256 ?? '') ||
    (action === 'verify') !== Boolean(values.statement)
  )
    throw new Error(
      'Use sign or verify with --archive DIRECTORY, --sha256 ARCHIVE_DIGEST and --key PEM. Verification also requires --statement FILE.',
    );
  /** @type {any} The signed statement is verified against the archive below. */
  const signedInput = action === 'verify' ? parseWireJson(await readLocalRecord(values.statement)) : undefined;
  const ids = values['dispositions-file']
    ? parseWireJson(await readLocalRecord(values['dispositions-file']))
    : (values.disposition ??
      (values['for-meet'] ? signedInput?.statement?.meetCloseout?.caseDispositions?.dispositionIds : undefined) ??
      []);
  if ((values['for-meet'] || action === 'handovers') && (!Array.isArray(ids) || ids.length > 1000))
    throw new Error('Supply a list of up to 1000 unresolved disposition IDs.');
  if (action === 'handovers') {
    console.log(JSON.stringify(await inspectMeetDispositions(values.archive, values.sha256, ids), null, 2));
  } else {
    const statement = await inspectOfficeCloseout(values.archive, values.sha256, {
      originals: values.original,
      fieldRegisterDigest: values['field-register'],
      dispositionIds: values['for-meet'] ? ids : undefined,
    });
    const pem = await readLocalRecord(values.key);
    if (action === 'sign') {
      const signed = signOfficeCloseout(statement, createPrivateKey(pem));
      const json = JSON.stringify(signed, null, values['field-register'] === undefined ? 2 : undefined);
      parseWireJson(Buffer.from(json + '\n'));
      console.log(json);
    } else {
      verifyOfficeCloseout(signedInput, statement, createPublicKey(pem));
      console.log(JSON.stringify({ verified: true, statement }, null, 2));
    }
  }
});
