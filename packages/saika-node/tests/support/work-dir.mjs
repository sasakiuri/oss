// SPDX-License-Identifier: MIT
// @ts-check
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Creates a private directory for one test and removes it after the test.
 * Directories live under the repository's ignored `.local/` folder unless `SAIKA_TEST_WORKDIR` names another root.
 * @param {import('node:test').TestContext} t
 * @param {string} prefix
 */
export function testDirectory(t, prefix) {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, `saika-node-${prefix}-`));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
