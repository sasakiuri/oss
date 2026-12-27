// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { truncateSync, writeFileSync } from 'node:fs';
import { devNull } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { readBoundedFile, readKeyMaterial } from '../src/ledger/local-file.mjs';

import { testDirectory } from './support/work-dir.mjs';

test('local reads reject devices and retain filesystem errors without echoing file content', (t) => {
  assert.throws(() => readBoundedFile(devNull, 1));
  const missing = join(testDirectory(t, 'local-file'), 'missing');
  assert.throws(() => readKeyMaterial(missing), { code: 'ENOENT' });
});

test('the byte limit is inclusive and does not silently truncate certificates or keys', (t) => {
  const file = join(testDirectory(t, 'local-key'), 'ca.pem');
  writeFileSync(file, 'private test fixture');
  assert.throws(() => readBoundedFile(file, 4), {
    name: 'SyntaxError',
    message: /^Expected a regular file within the size limit\.$/,
  });
  truncateSync(file, 1024 * 1024);
  assert.equal(readKeyMaterial(file).length, 1024 * 1024);
  truncateSync(file, 1024 * 1024 + 1);
  assert.throws(() => readKeyMaterial(file), /size limit/);
});
