// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import ts from 'typescript';

const script = fileURLToPath(new URL('../../cloudflare-build.sh', import.meta.url));
const { config, error } = ts.readConfigFile(
  fileURLToPath(new URL('../../wrangler.jsonc', import.meta.url)),
  ts.sys.readFile,
);
assert.equal(error, undefined);
assert.equal(config.assets.directory, './dist/cloudflare');

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'saika-cloudflare-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const cwd = join(root, 'packages/saika-docs');
  const stage = join(cwd, config.assets.directory);
  const log = join(root, 'commands');
  // Exercise the real staging commands without installing dependencies in the test checkout.
  await writeFile(join(root, 'npm'), '#!/bin/sh\necho "$*" >> "$LOG"\n[ "$*" != "$FAIL" ]\n', { mode: 0o755 });
  await mkdir(join(cwd, 'out/404'), { recursive: true });
  await mkdir(join(cwd, 'assets/fonts'), { recursive: true });
  for (const file of ['LICENSE', 'assets/fonts/OFL.txt', 'THIRD-PARTY-LICENSES.txt', 'out/index.html', 'out/_headers'])
    await writeFile(join(cwd, file), file);
  for (const file of ['404.html', '404/index.html']) await writeFile(join(cwd, 'out', file), 'not found');
  const build = (variables = {}) =>
    spawnSync('sh', [script], {
      cwd,
      encoding: 'utf8',
      env: {
        PATH: root + ':' + process.env.PATH,
        LOG: log,
        NEXT_PUBLIC_SITE_URL: 'https://docs.example.test',
        WORKERS_CI_BRANCH: '1.x',
        ...variables,
      },
    });
  return { cwd, stage, log, build };
}

test('Workers publishes only the verified site, rewrite and notices', async (t) => {
  const { cwd, stage, log, build } = await fixture(t);
  const result = build();
  assert.equal(result.status, 0, result.stderr);
  const [install, ...commands] = (await readFile(log, 'utf8')).trim().split('\n');
  assert.match(install, /^ci .*--workspace=@sasakiuri\/saika-docs .*--ignore-scripts/);
  assert.deepEqual(commands, ['run build:static', 'run test:static', 'run artifact:verify']);
  assert.equal(config.preview_urls, false);
  assert.equal(config.assets.not_found_handling, '404-page');
  assert.equal(await readFile(join(stage, '_redirects'), 'utf8'), '/404.html /404/ 200\n');
  await assert.rejects(readFile(join(cwd, 'out/_redirects')), { code: 'ENOENT' });
  for (const [name, contents] of [
    ['_headers', 'out/_headers'],
    ['index.html', 'out/index.html'],
    ['licenses/Apache-2.0.txt', 'LICENSE'],
    ['licenses/NotoSansJP-OFL.txt', 'assets/fonts/OFL.txt'],
    ['licenses/THIRD-PARTY-LICENSES.txt', 'THIRD-PARTY-LICENSES.txt'],
  ])
    assert.equal(await readFile(join(stage, name), 'utf8'), contents);
});

test('rejects preview branches and non-origin URLs before running npm', async (t) => {
  const { log, build } = await fixture(t);
  assert.equal(build({ WORKERS_CI_BRANCH: 'feature' }).status, 1);
  for (const url of ['', 'http://localhost', 'https://user@example.org', 'https://example.org/docs'])
    assert.equal(build({ NEXT_PUBLIC_SITE_URL: url }).status, 1);
  await assert.rejects(readFile(log), { code: 'ENOENT' });
});

test('failed checks or conflicting rewrite targets prevent staging', async (t) => {
  const { build, cwd, stage } = await fixture(t);
  for (const command of ['run build:static', 'run test:static', 'run artifact:verify'])
    assert.notEqual(build({ FAIL: command }).status, 0);
  await writeFile(join(cwd, 'out/404.html'), 'changed');
  assert.notEqual(build().status, 0);
  await writeFile(join(cwd, 'out/404.html'), 'not found');
  await writeFile(join(cwd, 'out/_redirects'), 'existing rule');
  assert.notEqual(build().status, 0);
  await assert.rejects(readFile(join(stage, 'index.html')), { code: 'ENOENT' });
});
