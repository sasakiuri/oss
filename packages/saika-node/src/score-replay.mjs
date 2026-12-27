// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';
import { readLocalRecord } from '@sasakiuri/saika-protocol/v3-node/node-credentials';

import { runCli } from './app/cli.mjs';
import {
  format,
  openReplay,
  prepareReplay,
  readReplay,
  readReplayRequest,
  replayRequest,
} from './records/replay/score-replay-store.mjs';
import { problem, wireRecordLimit } from './wire.mjs';

// A single submit may span multiple lines. Bound the raw record before decoding it.
async function readSubmission(file) {
  if (file !== undefined) return readLocalRecord(file);
  const bytes = Buffer.alloc(wireRecordLimit);
  let length = 0;
  for await (const chunk of process.stdin) {
    if (length + chunk.length > bytes.length) throw new Error('The submitted JSON exceeds the wire size limit.');
    bytes.set(chunk, length);
    length += chunk.length;
  }
  return bytes.subarray(0, length);
}

// Split before decoding so the wire reader sees malformed UTF-8. Keep one excess byte to reject
// an oversized request, then discard through its delimiter without buffering the rest of the line.
async function* requestLines() {
  const line = Buffer.alloc(wireRecordLimit + 1);
  let length = 0;
  let afterCR = false;
  for await (const chunk of process.stdin) {
    for (const byte of chunk) {
      const pairedLF = afterCR && byte === 10;
      afterCR = byte === 13;
      if (pairedLF) continue;
      if (afterCR || byte === 10) {
        yield line.subarray(0, length);
        length = 0;
      } else if (length < line.length) {
        line[length++] = byte;
      }
    }
  }
  if (length) yield line.subarray(0, length);
}

runCli(import.meta.main, async () => {
  const [action, dir, file] = process.argv.slice(2);
  if (!['import', 'submit', 'view', 'serve'].includes(action) || !dir || (action === 'import' && !file))
    throw new Error('Use import DIRECTORY ARCHIVE, submit DIRECTORY FILE, view DIRECTORY or serve DIRECTORY.');
  const initialize = action === 'import' ? prepareReplay(parseWireJson(await readLocalRecord(file))) : undefined;
  const { db, session } = openReplay(dir, { create: action === 'import', readOnly: action === 'view' });
  try {
    initialize?.(db);
    if (action === 'serve') {
      console.log(JSON.stringify({ format, bootId: session.bootId }));
      for await (const input of requestLines()) {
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
    } else if (action === 'submit') console.log(JSON.stringify(replayRequest(db, await readSubmission(file), session)));
    else {
      db.exec('BEGIN');
      console.log(JSON.stringify(readReplay(db, session)));
      db.exec('COMMIT');
    }
  } finally {
    db.close();
  }
});
