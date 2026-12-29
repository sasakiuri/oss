// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/hosting-headers.ts', import.meta.url));

async function hosting(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'saika-hosting-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const generate = (report) =>
    execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), script], {
      cwd,
      stdio: 'pipe',
      env: { PATH: process.env.PATH, SENTRY_CSP_REPORT_URI: report },
    });
  return { cwd, generate };
}

test('rejects Nginx variables before writing either set of hosting headers', async (t) => {
  const { cwd, generate } = await hosting(t);
  for (const name of ['$server_name', '${server_name}']) {
    const report = 'https://errors.example.test/csp/' + name;
    assert.throws(
      () => generate(report),
      (error) => error.stderr.toString().includes('SENTRY_CSP_REPORT_URI') && !error.stderr.toString().includes(report),
    );
    assert.deepEqual(await readdir(cwd), []);
  }
});

test('preserves an encoded dollar sign in both reporting headers', async (t) => {
  const { cwd, generate } = await hosting(t);
  const report = 'https://errors.example.test/csp/%24server_name?env=test';
  generate(report);
  for (const name of ['_headers', 'nginx-headers.conf']) {
    const content = await readFile(join(cwd, 'out', name), 'utf8');
    assert.equal(content.split(report).length, 3);
    assert.ok(!content.includes('$'));
  }
});
