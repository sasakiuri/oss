// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { runCli } from './app/cli.mjs';
import {
  createReplay,
  format,
  openReplay,
  readReplay,
  readReplayRequest,
  replayRequest,
} from './records/replay/score-replay-store.mjs';
import { problem } from './wire.mjs';

runCli(import.meta.main, async () => {
  const [action, dir, file] = process.argv.slice(2);
  if (!['import', 'submit', 'view', 'serve'].includes(action) || !dir)
    throw new Error('Use import DIRECTORY ARCHIVE, submit DIRECTORY FILE, view DIRECTORY or serve DIRECTORY.');
  const { db, session } = openReplay(dir, { create: action === 'import', readOnly: action === 'view' });
  try {
    if (action === 'import') createReplay(db, parseWireJson(readFileSync(file)));
    if (action === 'serve') {
      console.log(JSON.stringify({ format, bootId: session.bootId }));
      for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
        const input = Buffer.from(line);
        try {
          console.log(JSON.stringify(replayRequest(db, input, session)));
        } catch (error) {
          const { body } = problem(error);
          console.log(
            JSON.stringify({
              format,
              code: body.code,
              ...(body.code === 'STORAGE_FAULT' && {
                commandId: readReplayRequest(input).commandId,
                unconfirmedBytes: input.length,
              }),
            }),
          );
        }
      }
    } else if (action === 'submit') console.log(JSON.stringify(replayRequest(db, readFileSync(file ?? 0), session)));
    else {
      db.exec('BEGIN');
      console.log(JSON.stringify(readReplay(db, session)));
      db.exec('COMMIT');
    }
  } finally {
    db.close();
  }
});
