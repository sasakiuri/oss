// SPDX-License-Identifier: Apache-2.0
import { readFile, realpath, stat } from 'node:fs/promises';
import http from 'node:http';
import path from 'node:path';

import { files, verifyArtifact } from './lib/artifact.mjs';
import { previewPort } from './server.mjs';

const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.json': 'application/json',
  '.txt': 'text/plain',
  '.xml': 'application/xml',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
  '.wasm': 'application/wasm',
};

// The export records the build-time base even when preview runs in another shell.
async function previewBase(directory) {
  try {
    const manifest = JSON.parse(await readFile(path.join(directory, 'manifest.webmanifest'), 'utf8'));
    return manifest.scope.replace(/\/$/, '');
  } catch (error) {
    if (error.code === 'ENOENT') return process.env.NEXT_PUBLIC_BASE_PATH ?? '';
    throw error;
  }
}

const preview = process.argv[2] === '--preview';
const port = preview ? previewPort(process.argv[4]) : 5184;
const directory = await realpath(preview ? process.argv[3] : 'out');
if (preview) await files(directory); // Reject links and special files before starting either preview server.
const base = preview ? await previewBase(directory) : (process.env.NEXT_PUBLIC_BASE_PATH ?? '');
if (preview && base && !/^(?:\/[a-zA-Z0-9_-]+)+$/.test(base)) throw new Error('Invalid preview base path');
if (preview && !base) {
  // Keep the installed CLI and any extra preview flags for ordinary root exports.
  process.argv.splice(2, 3, directory, '--listen', `tcp://127.0.0.1:${port}`);
  process.env.NO_UPDATE_CHECK = '1';
  await import('serve/build/main.js');
} else {
  if (!preview) await verifyArtifact(directory);
  http
    .createServer(async (request, response) => {
      try {
        const pathname = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
        if (preview && (pathname === '/' || pathname === base)) {
          response.writeHead(302, { Location: base + '/' });
          response.end();
          return;
        }
        if (base && !pathname.startsWith(base + '/')) throw new Error('Outside base path');
        const relative = pathname.slice(base.length);
        if (relative.includes('..') || relative.includes('\\')) throw new Error('Invalid path');
        let file = path.join(directory, relative);
        if ((await stat(file)).isDirectory()) file = path.join(file, 'index.html');
        if ((await realpath(file)) !== file || !(await stat(file)).isFile()) throw new Error('Invalid preview file');
        const data = await readFile(file);
        response.writeHead(200, {
          'Content-Type': types[path.extname(file)] ?? 'application/octet-stream',
          'Cache-Control': 'no-store',
          'X-Content-Type-Options': 'nosniff',
        });
        response.end(data);
      } catch {
        response.writeHead(404);
        response.end('Not found');
      }
    })
    .listen(port, '127.0.0.1');
}
