// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { runCli } from './app/cli.mjs';
import { publicationChecks } from './client/publication-checks.mjs';

runCli(import.meta.main, async () => {
  const { values } = parseArgs({
    options: {
      reader: { type: 'string' },
      publication: { type: 'string' },
      notice: { type: 'string' },
      watch: { type: 'boolean' },
    },
  });
  for await (const result of publicationChecks(values)) {
    console.log(JSON.stringify(result));
    if (!values.watch) {
      if (result.verification === 'UNCONFIRMED') process.exitCode = 1;
      break;
    }
    await delay(5000);
  }
});
