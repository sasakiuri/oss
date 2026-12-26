// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Archives a ledger and runs the command line of `src/archive.mjs` on it, in this process.
import { join } from 'node:path';

import { archiveCommand } from '../../src/archive.mjs';
import { createArchive } from '../../src/records/archive/archive-snapshot.mjs';

/**
 * Archives the ledger `database` into the new directory `directory/name` and returns its path and SHA-256.
 * @param {string} database
 * @param {string} directory
 * @param {string} [name]
 */
export async function archiveLedger(database, directory, name = 'archive') {
  const path = join(directory, name);
  const manifest = await createArchive(database, path);
  return { path, sha256: manifest.file.sha256, manifest };
}

/**
 * Runs the archive tool's command table on `args` in this process and returns what the tool would print and its
 * exit status: 0, 2 for a result that needs review or 1 for a refusal. The main of `src/archive.mjs` only adds the
 * printing and the exit code, which its own test pins.
 * @param {...string} args
 * @returns {Promise<{ status: number, output: any, stdout: string, stderr: string }>}
 */
export async function runArchive(...args) {
  let status, stdout, stderr;
  try {
    const { result, review } = await archiveCommand(args);
    [status, stdout, stderr] = [review ? 2 : 0, `${JSON.stringify(result, null, 2)}\n`, ''];
  } catch (error) {
    const { message, report } = /** @type {Error & { report?: unknown }} */ (error);
    [status, stdout, stderr] = [1, report ? `${JSON.stringify(report, null, 2)}\n` : '', `${message}`.trim()];
  }
  let output = null;
  try {
    output = stdout ? JSON.parse(stdout) : null;
  } catch {
    output = null;
  }
  return { status, output, stdout, stderr };
}
