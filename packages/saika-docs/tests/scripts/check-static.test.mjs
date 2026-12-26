// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('../../scripts/check-static.ts', import.meta.url));

test('static validation requires the exported route for every catalog entry', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'saika-static-check-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const out = path.join(cwd, 'out');
  await mkdir(path.join(out, 'guide/404-errors'), { recursive: true });
  await mkdir(path.join(cwd, '.generated'));
  await writeFile(
    path.join(cwd, '.generated/documents.json'),
    JSON.stringify([{ href: '/' }, { href: '/guide/404-errors/' }]),
  );
  await writeFile(path.join(out, '_headers'), 'Content-Security-Policy');
  const html = '<!doctype html><h1>Manual</h1>';
  await writeFile(path.join(out, 'index.html'), html);
  for (let i = 0; i < 22; i++) await writeFile(path.join(out, `other-${i}.html`), html);
  const check = () =>
    execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), script], { cwd, stdio: 'pipe' });

  assert.throws(check, (error) => error.stderr.toString().includes('/guide/404-errors/'));
  await writeFile(path.join(out, 'guide/404-errors/index.html'), html);
  check();
});

test('static links must include the configured base path as a complete segment', async (t) => {
  const cwd = await mkdtemp(path.join(tmpdir(), 'saika-static-check-'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const out = path.join(cwd, 'out');
  const html = '<!doctype html><h1>Guide</h1>';
  for (const dir of ['guide', 'saika-other/guide']) {
    await mkdir(path.join(out, dir), { recursive: true });
    await writeFile(path.join(out, dir, 'index.html'), html);
  }
  await mkdir(path.join(cwd, '.generated'));
  await writeFile(path.join(cwd, '.generated/documents.json'), JSON.stringify([{ href: '/guide/' }]));
  await writeFile(path.join(out, '_headers'), 'Content-Security-Policy');
  const check = (base) =>
    execFileSync(process.execPath, ['--import', import.meta.resolve('tsx'), script], {
      cwd,
      stdio: 'pipe',
      env: { ...process.env, NEXT_PUBLIC_BASE_PATH: base, NEXT_PUBLIC_SITE_URL: 'http://localhost:5175' + base },
    });
  const link = (href) => writeFile(path.join(out, 'index.html'), html + `<a href="${href}">Read</a>`);
  await link('/saika/guide/?a=1#top');
  check('/saika');
  await link('/guide/');
  check('');
  assert.throws(
    () => check('/saika'),
    (error) => error.stderr.toString().includes('outside base path /guide/'),
  );
  await link('/saika-other/guide/');
  assert.throws(
    () => check('/saika'),
    (error) => error.stderr.toString().includes('outside base path /saika-other/guide/'),
  );
});
