// SPDX-License-Identifier: MIT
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
