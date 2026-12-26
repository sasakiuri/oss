// SPDX-License-Identifier: Apache-2.0
// @ts-check
// Work directories for tests. They live under the repository's ignored `.local/` folder, or under
// `SAIKA_TEST_WORKDIR` when it is set (for example a local disk when the checkout is on a network share).
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Creates a private work directory. The caller removes it, for example in the hook that also closes the
 * ledger stored there, so the files are closed before they are removed.
 * @param {string} prefix
 */
export function workDirectory(prefix) {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  return mkdtempSync(join(root, `saika-node-${prefix}-`));
}

/**
 * Creates a private work directory and removes it after the test. Hooks run in the order they are added, so
 * add hooks that close files in this directory before calling this.
 * @param {import('node:test').TestContext} t
 * @param {string} prefix
 */
export function testDirectory(t, prefix) {
  const dir = workDirectory(prefix);
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
