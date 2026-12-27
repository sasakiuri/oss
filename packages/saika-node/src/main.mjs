// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { parseArgs } from 'node:util';

import { runCli } from './app/cli.mjs';
import { readNodeConfig } from './app/node-config.mjs';
import { NodeStore } from './app/node-store.mjs';
import { requireOfficeProtocol } from './app/office-protocol.mjs';
import { requireListenerRuntime } from './app/office-runtime.mjs';
import { startSolo } from './app/solo.mjs';
import { createNodeServer } from './http/server.mjs';
import { startVenueSync } from './venue-sync/service.mjs';
import { problem } from './wire.mjs';

export function startNode(filename) {
  const startup = readNodeConfig(filename);
  if (!('tls' in startup)) return startSolo(startup.config, filename);
  const { config, tls } = startup;
  requireListenerRuntime(process.versions.node, config.host);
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

runCli(import.meta.main, () => {
  const { values } = parseArgs({ options: { config: { type: 'string' }, 'protocol-sha256': { type: 'string' } } });
  if (!values.config) throw new Error('Usage: npm start -- --config /path/to/node.json');
  if (values['protocol-sha256'] !== undefined) requireOfficeProtocol(values['protocol-sha256']);
  try {
    if (process.stderr.isTTY) {
      console.error('Keep this login session open while Saika Node is running. Signing out can stop this process.');
    }
    /** @type {{ close(): void, closeIdleConnections?: () => void }} The HTTPS server, or the solo Node. */
    const server = startNode(values.config);
    const stop = () => {
      server.close();
      server.closeIdleConnections?.();
    };
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  } catch (error) {
    // A storage fault names its problem code; every other failure prints its message.
    const { code } = problem(error).body;
    if (code !== 'STORAGE_FAULT') throw error;
    console.error(`${code}: ${error.message}`);
    process.exitCode = 1;
  }
});
