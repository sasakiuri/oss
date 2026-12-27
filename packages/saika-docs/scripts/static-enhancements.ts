// SPDX-License-Identifier: Apache-2.0
import { readFile, writeFile } from 'node:fs/promises';

import { JSDOM } from 'jsdom';

import { publicEnv, readServerEnv } from '../src/shared/config/env';
import { contentSecurityPolicy } from '../src/shared/config/security';

import { files, inventory, sha256 } from './lib/artifact.mjs';
import { scriptHashes } from './lib/script-hashes';

const base = publicEnv.NEXT_PUBLIC_BASE_PATH;
const root = 'out';
await writeFile(
  `${root}/sw-register.js`,
  `if('serviceWorker' in navigator){const worker=new URL('sw.js',document.currentScript.src);window.addEventListener('load',()=>navigator.serviceWorker.register(worker.href,{scope:new URL('./',worker).pathname}));}\n`,
);
const serverEnv = readServerEnv();
for (const file of (await files(root)).filter((name) => name.endsWith('.html'))) {
  const dom = new JSDOM(await readFile(`${root}/${file}`, 'utf8'));
  const document = dom.window.document;
  const registration = document.createElement('script');
  registration.src = `${base}/sw-register.js`;
  registration.defer = true;
  document.head.append(registration);
  const meta = document.createElement('meta');
  meta.httpEquiv = 'Content-Security-Policy';
  meta.content = contentSecurityPolicy(publicEnv, serverEnv, { scriptHashes: scriptHashes(document) });
  document.head.prepend(meta);
  await writeFile(`${root}/${file}`, dom.serialize());
  dom.window.close();
}
const entries = await inventory(root);
// Only public static documents/assets. No authenticated server routes or runtime responses are cached.
const assets = entries.filter(
  ({ file, bytes }) =>
    file !== 'sw.js' &&
    bytes < 2_000_000 &&
    !/^(?:api|backend)\//.test(file) &&
    (file === 'search-index.json' || /\.(?:html|js|css|woff2|png|svg|webp|ico)$/.test(file)),
);
const integrity = Object.fromEntries(
  assets.map(({ file, sha256 }) => [
    `${base}/${file.replace(/(^|\/)index\.html$/, '$1')}`,
    `sha256-${Buffer.from(sha256, 'hex').toString('base64')}`,
  ]),
);
if (Object.keys(integrity).length !== assets.length) throw new Error('Duplicate offline asset path');
const version = sha256(JSON.stringify(integrity));
await writeFile(
  `${root}/sw.js`,
  `// SPDX-License-Identifier: Apache-2.0
const FILES = ${JSON.stringify(integrity)};
const PREFIX = 'saika-docs-' + self.registration.scope + '#';
const CACHE = PREFIX + '${version}';
self.addEventListener('install', event => {
  // Reject the entire update if any file redirects or differs from this export.
  const requests = Object.entries(FILES).map(([path, integrity]) =>
    new Request(path, { mode: 'same-origin', credentials: 'omit', redirect: 'error', integrity })
  );
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(requests)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys().then(keys => Promise.all(
    keys.filter(key => key.startsWith(PREFIX) && key !== CACHE).map(key => caches.delete(key))
  )).then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin || url.search ||
      request.headers.has('authorization') || !Object.hasOwn(FILES, url.pathname)) return;
  event.respondWith(caches.open(CACHE).then(cache => cache.match(url.pathname)).then(hit => hit || fetch(request)));
});
`,
);
await writeFile(
  `${root}/security-policy.json`,
  JSON.stringify({ contentSecurityPolicy: contentSecurityPolicy(publicEnv, serverEnv) }, null, 2) + '\n',
);
console.log(`Added per-page CSP hashes and a versioned offline cache (${assets.length} files).`);
