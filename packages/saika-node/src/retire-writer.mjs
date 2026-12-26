// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { runCli } from './app/cli.mjs';
import { retireOfficeWriter } from './ledger/writer-lease.mjs';
import { validateRecord } from './wire.mjs';

runCli(import.meta.main, async () => {
  const { values } = parseArgs({ options: { config: { type: 'string' }, reason: { type: 'string' } } });
  if (!values.config || !values.reason)
    throw new Error('Usage: retire-writer.mjs --config OLD_ACTIVE_CONFIG --reason REASON');
  const config = JSON.parse(readFileSync(values.config, 'utf8'));
  if (config.mode !== 'ACTIVE' || typeof config.database !== 'string' || !config.database)
    throw new Error('Supply the original ACTIVE service configuration and its local ledger.');
  for (const key of ['workspaceId', 'meetId', 'profileId']) validateRecord('Id', config[key]);
  const record = retireOfficeWriter(
    resolve(dirname(values.config), config.database),
    config,
    validateRecord('Reason', values.reason),
  );
  console.log(JSON.stringify(record));
});
