// SPDX-License-Identifier: MIT
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { readNodeConfig } from './node-config.mjs';
import { NodeStore } from './node-store.mjs';
import { requireOfficeProtocol } from './office-protocol.mjs';
import { createNodeServer } from './server.mjs';
import { startSolo } from './solo.mjs';
import { startVenueSync } from './venue-sync/service.mjs';
import { problem } from './wire.mjs';

export function startNode(filename) {
  const { config, tls } = readNodeConfig(filename);
  if (config.profile === 'solo') return startSolo(config, filename);
  const store = new NodeStore(config);
  let server, exchange;
  try {
    server = createNodeServer(config, tls, store);
    if (store.venue) exchange = startVenueSync(store.venue);
  } catch (error) {
    store.close();
    throw error;
  }
  let closed = false;
  const closeStore = () => {
    if (!closed) {
      closed = true;
      exchange?.close();
      store.close();
    }
  };
  server.once('close', closeStore);
  server.once('error', (error) => {
    if (!server.listening) closeStore();
    if (server.listenerCount('error') === 0) throw error;
  });
  server.listen(config.port, config.host);
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { config: { type: 'string' }, 'protocol-sha256': { type: 'string' } } });
  if (!values.config) throw new Error('Usage: npm start -- --config /path/to/node.json');
  if (values['protocol-sha256'] !== undefined) requireOfficeProtocol(values['protocol-sha256']);
  try {
    if (process.stderr.isTTY) {
      console.error('Keep this login session open while Saika Node is running. Signing out can stop this process.');
    }
    const server = startNode(values.config);
    const stop = () => {
      server.close();
      server.closeIdleConnections?.();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    const { code } = problem(error).body;
    if (code !== 'STORAGE_FAULT') throw error;
    console.error(`${code}: ${error.message}`);
    process.exitCode = 1;
  }
}
