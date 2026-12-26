// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';

import { runCli } from './app/cli.mjs';
import { initialize, nextMeet, readReceipt, retryDelivery, submitOriginal } from './app/solo.mjs';
import { inspect, readProfile } from './records/personal/solo-capture.mjs';

runCli(import.meta.main, async () => {
  const {
    values,
    positionals: [action, directory, file],
  } = parseArgs({
    allowPositionals: true,
    options: {
      person: { type: 'string' },
      device: { type: 'string' },
      after: { type: 'string', default: '0' },
      edition: { type: 'string' },
      shared: { type: 'boolean' },
    },
  });
  if (!directory) throw new Error('Supply the personal profile directory.');
  const dir = resolve(directory);
  let result;
  if (action === 'init') result = initialize(dir, values.person, values.device, undefined, values.shared);
  else {
    const config = JSON.parse(readFileSync(join(dir, 'node.json'), 'utf8'));
    readProfile(config);
    if (action === 'submit' || action === 'replace-source') {
      result = submitOriginal(config, dir, file, action === 'replace-source');
    } else if (action === 'receipt' && file) result = readReceipt(config, dir, file);
    else if (action === 'retry' && file) result = retryDelivery(config, dir, file);
    else if (['sources', 'clock-run', 'clock-editions'].includes(action))
      result = inspect(config, dir, values.after, null, action);
    else if (action === 'next-meet') result = nextMeet(config, dir, file, values.edition);
    else if (action === 'history') result = inspect(config, dir, values.after);
    else
      throw new Error(
        'Use init, submit, replace-source, sources, receipt, retry, history, clock-run, clock-editions or next-meet.',
      );
  }
  console.log(JSON.stringify(result));
});
