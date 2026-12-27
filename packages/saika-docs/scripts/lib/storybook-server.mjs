// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { lstat } from 'node:fs/promises';
import { resolve } from 'node:path';

import { preview } from 'vite';

import { files } from './artifact.mjs';

// Use the socket owned by this run. A successful fetch on a fixed port could belong to another process.
export async function startStorybookServer(directory = 'storybook-static') {
  if (!(await lstat(directory)).isDirectory() || !(await files(directory)).includes('index.json')) {
    throw new Error('Expected a local Storybook build');
  }
  const server = await preview({
    configFile: false,
    envDir: false,
    appType: 'mpa',
    build: { outDir: resolve(directory) },
    preview: { host: '127.0.0.1', port: 0, strictPort: true, cors: false },
  });
  const address = server.httpServer.address();
  if (!address || typeof address === 'string' || address.address !== '127.0.0.1') {
    await server.close();
    throw new Error('Expected a loopback Storybook server');
  }
  return { url: `http://127.0.0.1:${address.port}`, close: () => server.close() };
}
