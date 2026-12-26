// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { constants } from 'node:fs';
import { open, stat } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

import { parseWireJson } from '@sasakiuri/saika-protocol/v3/json';

import { runCli } from './app/cli.mjs';
import { readLocalRecord } from './client/office-client.mjs';
import {
  maxOfficialResultBytes,
  readOfficialResult,
  registeredExport,
} from './records/results/official-result-xml.mjs';
import { ApiError } from './wire.mjs';

/**
 * @typedef {object} ExportState The state of the export file, printed as one line.
 * @property {string} state READY or WAITING.
 * @property {string} [version] The edition of a READY file.
 * @property {string} [documentDigest]
 * @property {object[]} [rows] The issued individual totals.
 * @property {string} [code] Why the file is WAITING.
 * @property {{ version: string, documentDigest: string }} [lastComplete] The last READY edition, while WAITING.
 */

/** @returns {Promise<ExportState>} */
async function inspectFile(file, profile) {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | constants.O_NONBLOCK);
    const before = await handle.stat({ bigint: true });
    if (!before.isFile() || before.size > BigInt(maxOfficialResultBytes))
      throw new ApiError(422, 'EXTERNAL_RESULT_TOO_LARGE');
    const bytes = Buffer.alloc(Number(before.size));
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new ApiError(422, 'EXTERNAL_RESULT_FILE_CHANGED');
      offset += bytesRead;
    }
    const after = await stat(file, { bigint: true });
    if (
      before.dev !== after.dev ||
      before.ino !== after.ino ||
      before.size !== after.size ||
      before.mtimeNs !== after.mtimeNs ||
      before.ctimeNs !== after.ctimeNs
    )
      throw new ApiError(422, 'EXTERNAL_RESULT_FILE_CHANGED');
    return { state: 'READY', ...readOfficialResult(bytes, profile) };
  } catch (error) {
    if (!(error instanceof ApiError) && !['ENOENT', 'EBUSY', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    return { state: 'WAITING', code: error.code };
  } finally {
    await handle?.close();
  }
}

runCli(import.meta.main, async () => {
  const { values } = parseArgs({
    options: { profile: { type: 'string' }, file: { type: 'string' }, watch: { type: 'boolean' } },
  });
  if (!values.profile || !values.file)
    throw new Error('Specify --profile FILE and --file RESULT.xml, with optional --watch.');
  const profile = registeredExport(parseWireJson(await readLocalRecord(values.profile)));
  let last, lastComplete;
  do {
    let result = await inspectFile(values.file, profile);
    if (result.state === 'READY') {
      if (
        lastComplete &&
        (BigInt(result.version) < BigInt(lastComplete.version) ||
          (result.version === lastComplete.version && result.documentDigest !== lastComplete.documentDigest))
      ) {
        result = { state: 'WAITING', code: 'EXTERNAL_RESULT_VERSION_STALE' };
      } else {
        lastComplete = { version: result.version, documentDigest: result.documentDigest };
      }
    }
    if (result.state === 'WAITING' && lastComplete) result.lastComplete = lastComplete;
    const line = JSON.stringify(result);
    if (line !== last)
      await new Promise((ok, bad) => process.stdout.write(line + '\n', (error) => (error ? bad(error) : ok())));
    last = line;
    if (!values.watch) {
      if (result.state !== 'READY') process.exitCode = 2;
      break;
    }
    await delay(1000);
  } while (true);
});
