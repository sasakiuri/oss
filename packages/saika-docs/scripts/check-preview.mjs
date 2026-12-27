// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';

import { JSDOM } from 'jsdom';

import { startServer } from './server.mjs';

process.env.DOCS_PREVIEW_AUTH = '1';
process.env.PREVIEW_AUTH_USER = 'preview-test';
process.env.PREVIEW_AUTH_PASSWORD = randomUUID();
const server = await startServer(5186);
try {
  assert.ok(server.httpCredentials && server.httpCredentials.password !== process.env.PREVIEW_AUTH_PASSWORD);
  const original = Buffer.from(`${process.env.PREVIEW_AUTH_USER}:${process.env.PREVIEW_AUTH_PASSWORD}`).toString(
    'base64',
  );
  const inherited = await fetch(server.url + '/', { headers: { Authorization: `Basic ${original}` } });
  assert.equal(inherited.status, 401, 'Local checks must use credentials unique to the server');
  for (const [method, pathname] of [
    ['GET', '/'],
    ['GET', '/api/health/'],
    ['GET', '/search-index.json'],
    ['GET', '/rss.xml'],
    ['GET', '/icon-192.png'],
    ['POST', '/api/vitals/'],
  ]) {
    const response = await fetch(server.url + pathname, { method });
    assert.equal(response.status, 401, `${method} ${pathname}`);
    assert.match(response.headers.get('cache-control'), /no-store/);
  }
  const wrong = await fetch(server.url + '/', { headers: { Authorization: 'Basic invalid' } });
  assert.equal(wrong.status, 401);
  const health = await fetch(server.url + '/api/health/', { headers: server.headers });
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { status: 'ok' });
  assert.match(health.headers.get('cache-control'), /no-store/);
  const html = await fetch(server.url + '/', { headers: server.headers });
  assert.equal(html.status, 200);
  assert.match(html.headers.get('cache-control') ?? '', /no-store/);
  const policy = html.headers.get('content-security-policy') ?? '';
  for (const directive of ["base-uri 'none'", "script-src-attr 'none'", "frame-ancestors 'none'"]) {
    assert.ok(
      policy
        .split(';')
        .map((item) => item.trim())
        .includes(directive),
      `Missing ${directive}`,
    );
  }
  const source = await html.text();
  const dom = new JSDOM(source);
  try {
    const document = dom.window.document;
    const meta = document.head.querySelector('meta[http-equiv="Content-Security-Policy"]');
    assert.ok(meta, 'Preview must include a page-specific policy');
    const rule = meta.content.split(';').find((item) => item.trim().startsWith('script-src '));
    assert.ok(rule && !rule.includes("'unsafe-inline'") && !rule.includes("'unsafe-eval'"));
    const expected = new Set();
    for (const script of document.scripts) {
      assert.ok(meta.compareDocumentPosition(script) & dom.window.Node.DOCUMENT_POSITION_FOLLOWING);
      if (!script.hasAttribute('src'))
        expected.add(`'sha256-${createHash('sha256').update(script.textContent).digest('base64')}'`);
    }
    assert.ok(expected.size);
    assert.deepEqual(new Set(rule.split(/\s+/).filter((item) => item.startsWith("'sha256-"))), expected);
  } finally {
    dom.window.close();
  }
  const asset = source.match(/src="([^"]*\/_next\/static\/[^" ]+\.js)"/)?.[1];
  assert.ok(asset, 'The page references a generated JavaScript asset');
  const origin = new URL(server.url).origin;
  assert.equal((await fetch(origin + asset)).status, 401);
  assert.equal((await fetch(origin + asset, { headers: server.headers })).status, 200);
  console.log('Preview authentication protects pages, API methods and generated assets.');
} finally {
  server.close();
}
