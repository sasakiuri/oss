// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import test from 'node:test';

import { openSslPaths, systemPowerShell } from '../src/ledger/system-tools.mjs';

test('resolves the Windows credential writer and filesystem checks only under the system directory', () => {
  assert.equal(systemPowerShell('D:\\Windows'), 'D:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe');
  for (const root of ['', '.', 'C:Windows', '\\Windows', '\\\\server\\share']) {
    assert.throws(() => systemPowerShell(root), /system directory/);
  }
});

test('selects only absolute, drive-qualified Windows OpenSSL candidates in PATH order', () => {
  assert.deepEqual(openSslPaths(';.;\\bin;C:bin;tools;"D:\\Program Files\\OpenSSL";\\\\server\\bin;E:\\bin;', true), [
    'D:\\Program Files\\OpenSSL\\openssl.exe',
    'E:\\bin\\openssl.exe',
  ]);
});

test('ignores empty and relative OpenSSL search locations on POSIX', () => {
  assert.deepEqual(openSslPaths('.::/opt/bin:local:../tools:/usr/bin:', false), [
    '/opt/bin/openssl',
    '/usr/bin/openssl',
  ]);
});
