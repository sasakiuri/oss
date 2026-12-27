// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { JSDOM } from 'jsdom';

const require = createRequire(import.meta.url);
const script = fileURLToPath(new URL('../../scripts/server-csp.ts', import.meta.url));
const rule = "script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' https://www.clarity.ms";

test('server and standalone builds allow only their own inline scripts and retain configured hosts', async () => {
  const root = await mkdtemp(join(tmpdir(), 'saika-page-policy-'));
  const relativeAppDir = join('packages', 'saika-docs');
  const paths = ['.next/server/app', join('.next/standalone', relativeAppDir, '.next/server/app')];
  const pages = { 'index.html': 'const home = 1;\r\n', 'manual/install.html': 'const manual = 2;' };
  const html = (body) =>
    `<!DOCTYPE html><html><head><meta charSet="utf-8"/><script src="/client.js"></script></head><body><script>${body}</script></body></html>`;
  const run = () =>
    execFileSync(process.execPath, [require.resolve('tsx/cli'), script], {
      cwd: root,
      env: { PATH: process.env.PATH },
      stdio: 'pipe',
    });
  try {
    for (const path of paths) {
      await mkdir(join(root, path, 'manual'), { recursive: true });
      for (const [name, body] of Object.entries(pages)) await writeFile(join(root, path, name), html(body));
    }
    await writeFile(
      join(root, '.next/required-server-files.json'),
      JSON.stringify({ config: { output: 'standalone' }, relativeAppDir }),
    );
    const manifest = join(root, '.next/routes-manifest.json');
    await writeFile(manifest, JSON.stringify({ headers: [] }));
    assert.throws(run, /Expected the production script policy/);
    const header = { key: 'Content-Security-Policy', value: `default-src 'self'; ${rule}; frame-ancestors 'none'` };
    await writeFile(manifest, JSON.stringify({ headers: [{ headers: [header] }] }));
    run();
    for (const path of paths) {
      for (const [name, body] of Object.entries(pages)) {
        const result = await readFile(join(root, path, name), 'utf8');
        const dom = new JSDOM(result);
        try {
          const meta = dom.window.document.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
          const hash = createHash('sha256').update(body.replaceAll('\r\n', '\n')).digest('base64');
          assert.equal(meta.content, `script-src 'self' 'sha256-${hash}' 'wasm-unsafe-eval' https://www.clarity.ms`);
          assert.ok(result.indexOf(meta.outerHTML) < result.indexOf('<script'));
          assert.equal(result.replace(meta.outerHTML, ''), html(body));
        } finally {
          dom.window.close();
        }
      }
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
