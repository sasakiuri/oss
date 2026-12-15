// SPDX-License-Identifier: MIT
// @ts-check
// Archives a ledger and runs `src/archive.mjs` on it as an operator does, by path in a separate process.
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { createArchive } from '../../src/records/archive/archive-snapshot.mjs';

const cli = fileURLToPath(new URL('../../src/archive.mjs', import.meta.url));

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
 * Runs `archive.mjs` with `args` and returns the exit status, the printed JSON (or null) and stderr.
 * @param {...string} args
 * @returns {{ status: number | null, output: any, stdout: string, stderr: string }}
 */
export function runArchive(...args) {
  const run = spawnSync(process.execPath, ['--no-warnings', cli, ...args], { encoding: 'utf8' });
  if (run.error) throw run.error;
  let output = null;
  try {
    output = run.stdout ? JSON.parse(run.stdout) : null;
  } catch {
    output = null;
  }
  return { status: run.status, output, stdout: run.stdout, stderr: run.stderr.trim() };
}
