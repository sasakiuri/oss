// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';

import { JSDOM } from 'jsdom';

import { publicEnv } from '../src/shared/config/env';

import { files } from './lib/artifact.mjs';
import { readDocumentCatalog } from './lib/document-catalog';

const exported = await files('out');
const errorPages = new Set(['404.html', '404/index.html', '_not-found.html', '_not-found/index.html']);
const html = new Set(exported.filter((file) => file.endsWith('.html') && !errorPages.has(file)));
const documents = await readDocumentCatalog();
assert(documents.length > 0, 'The document catalog is empty');
for (const { href } of documents)
  assert(html.has(path.posix.join(href.slice(1), 'index.html')), `Missing exported document: ${href}`);
let links = 0;
for (const page of html) {
  const file = path.join('out', page);
  const document = new JSDOM(await readFile(file, 'utf8')).window.document;
  assert(document.querySelector('h1'), `${file}: missing h1`);
  for (const node of document.querySelectorAll('a[href],script[src],img[src],link[rel=stylesheet]')) {
    const href = node.getAttribute('href') ?? node.getAttribute('src') ?? '';
    if (!href.startsWith('/') || href.startsWith('//')) continue;
    const pathname = decodeURIComponent(href.split(/[?#]/)[0] ?? '');
    const base = publicEnv.NEXT_PUBLIC_BASE_PATH;
    assert(!base || pathname.startsWith(base + '/'), `${file}: outside base path ${href}`);
    const clean = pathname.slice(base.length);
    const target = path.join('out', clean);
    assert(!path.relative('out', target).startsWith('..'), `${file}: escaped export root`);
    try {
      const info = await stat(target);
      if (info.isDirectory()) await stat(path.join(target, 'index.html'));
    } catch {
      throw new Error(`${file}: broken exported link ${href}`);
    }
    links++;
  }
}
assert((await readFile('out/_headers', 'utf8')).includes('Content-Security-Policy'));
assert(!exported.some((file) => /api\/vitals/.test(file)), 'Server-only integrations must not be exported');
console.log(`Validated ${html.size} HTML pages and ${links} local links/assets.`);
