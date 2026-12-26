// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { resolve } from 'node:path';

import { runCli } from './app/cli.mjs';
import { openLedgerReader } from './ledger/ledger-format.mjs';
import { clockReadings } from './records/procedures/exhibition-clocks.mjs';

runCli(import.meta.main, async () => {
  if (process.argv.length !== 3) throw new Error('Use exhibition-timing.mjs LEDGER.');
  const db = openLedgerReader(resolve(process.argv[2]));
  try {
    db.exec('BEGIN');
    console.log(JSON.stringify(clockReadings(db), null, 2));
  } finally {
    db.close();
  }
});
