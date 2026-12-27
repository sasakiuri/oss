// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { readAccessJson, serializeGrants } from '../src/app/access-json.mjs';

import { testDirectory } from './support/work-dir.mjs';

test('grants larger than a wire request are valid, but oversized files are rejected before parsing', (t) => {
  const path = join(testDirectory(t, 'access-size'), 'access.json');
  writeFileSync(path, ' '.repeat(300 * 1024) + '[]');
  assert.deepEqual(readAccessJson(path), []);
  truncateSync(path, 64 * 1024 * 1024 + 1);
  assert.throws(() => readAccessJson(path), /size limit/);
});

test('grant serialization measures UTF-8 bytes and leaves room for a compact registry', () => {
  assert.equal(serializeGrants([1]), '[\n  1\n]\n');
  const chunk = 'é'.repeat(1024 * 1024 - 2);
  const large = Array(32).fill(chunk);
  assert.equal(Buffer.byteLength(serializeGrants(large)), 64 * 1024 * 1024 - 30);
  assert.throws(() => serializeGrants([...large, 'X'.repeat(30)]), /size limit/);
});
