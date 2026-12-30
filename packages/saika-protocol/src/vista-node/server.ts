// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';

import { VISTA_API_BASE_PATH, VistaIdentitySchema, type VistaIdentity } from '../Vista';

import { createVistaDiscovery, localAddresses } from './discovery';
import { decrypt, encrypt, keyFor } from './envelope';
import type { VistaServer } from './listener';
import { RequestHistory } from './requestHistory';
import { IDENTITY_PATH, SECURE_PATH, MAX_BYTES, TIMEOUT_MS, readBounded } from './transport';

const CLOCK_WINDOW_MS = 30_000;
const HISTORY_MS = CLOCK_WINDOW_MS * 2;
const MAX_NONCES = 20_000;
const MAX_CONNECTIONS = 256;
const MAX_BUFFERED_REQUEST_BYTES = 4 * MAX_BYTES;

interface VistaServerOptions {
  identity: VistaIdentity;
  secret: string | (() => string);
  port?: number;
  handle: (method: string, path: string, body: unknown) => unknown | Promise<unknown>;
}

type VistaRequest = {
  serverSession: string;
  requestId: string;
  timestamp: number;
  method: 'GET' | 'POST';
  path: string;
  body?: unknown;
};

function isRequestFor(message: Record<string, unknown>, sourceId: string): message is VistaRequest {
  return (
    message.direction === 'request' &&
    typeof message.serverSession === 'string' &&
    typeof message.requestId === 'string' &&
    message.requestId.length <= 128 &&
    typeof message.timestamp === 'number' &&
    Number.isFinite(message.timestamp) &&
    (message.targetId === null || message.targetId === sourceId) &&
    (message.method === 'GET' || message.method === 'POST') &&
    typeof message.path === 'string' &&
    message.path.startsWith(`${VISTA_API_BASE_PATH}/`) &&
    message.path.length <= 4096
  );
}

export async function createVistaServer(options: VistaServerOptions): Promise<VistaServer> {
  const identity = VistaIdentitySchema.parse(options.identity);
  const readSecret = typeof options.secret === 'function' ? options.secret : () => options.secret as string;
  keyFor(readSecret());
  const nonces = new RequestHistory(MAX_NONCES, HISTORY_MS);
  const sessions: { id: string; issued: number }[] = [];
  const requestBudget = { remaining: MAX_BUFFERED_REQUEST_BYTES };
  let closed = false;

  // A listener challenge must expire before any ID consumed under it can be forgotten.
  // Use elapsed time for both, and overlap challenges so an in-flight request survives rotation.
  function currentSession(): string {
    const now = performance.now();
    const current = sessions[0];
    if (current && now - current.issued < HISTORY_MS / 2) return current.id;
    const id = randomUUID();
    sessions.unshift({ id, issued: now });
    if (sessions.length > 2) sessions.pop();
    return id;
  }

  // Check the pairing after each asynchronous boundary. A rotation invalidates in-flight work.
  async function handleSecure(req: IncomingMessage, res: ServerResponse): Promise<void> {
    let message: VistaRequest;
    const authorizedSecret = readSecret();
    const key = keyFor(authorizedSecret);
    try {
      const decoded = decrypt(key, await readBounded(req, MAX_BYTES, requestBudget));
      const now = performance.now();
      if (!isRequestFor(decoded, identity.sourceId) || closed || readSecret() !== authorizedSecret)
        throw new Error('Unauthorized');
      if (!sessions.some(({ id, issued }) => decoded.serverSession === id && now - issued < HISTORY_MS))
        throw new Error('Unauthorized');
      message = decoded;
      // Consume the request ID before dispatch, even if the clock or application later rejects it.
      if (!nonces.consume(message.requestId, now)) throw new Error('Unauthorized');
    } catch {
      res.writeHead(401).end('{}');
      return;
    }
    let response: unknown;
    if (closed || readSecret() !== authorizedSecret) {
      res.writeHead(401).end('{}');
      return;
    }
    try {
      if (Math.abs(Date.now() - message.timestamp) > CLOCK_WINDOW_MS) {
        throw new Error('Vista request expired or device clocks are out of sync. Synchronize both PCs and retry.');
      }
      response = {
        ok: true,
        value: await options.handle(message.method, message.path, message.body),
      };
    } catch (error) {
      // Authenticated clock and application errors are encrypted. Stack traces and secrets stay local.
      response = { ok: false, error: error instanceof Error ? error.message.slice(0, 1024) : 'Vista request failed' };
    }
    if (closed || res.destroyed) return;
    if (readSecret() !== authorizedSecret) {
      res.writeHead(401).end('{}');
      return;
    }
    const payload = encrypt(key, {
      direction: 'response',
      serverSession: message.serverSession,
      requestId: message.requestId,
      sourceId: identity.sourceId,
      response,
    });
    // The encrypted envelope contains only ASCII JSON and Base64, even for Unicode responses.
    if (payload.length > MAX_BYTES) {
      res.writeHead(413).end('{}');
      return;
    }
    res.end(payload, 'ascii');
  }

  const server = createServer({ maxHeaderSize: 8192, connectionsCheckingInterval: 1000 }, (req, res) => {
    const deadline = setTimeout(() => {
      req.destroy();
      res.destroy();
    }, TIMEOUT_MS);
    res.on('close', () => clearTimeout(deadline));
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === IDENTITY_PATH) {
      res.end(JSON.stringify({ ...identity, serverSession: currentSession() }));
      return;
    }
    if (req.method !== 'POST' || req.url !== SECURE_PATH || closed) {
      res.writeHead(404).end('{}');
      return;
    }
    if (Number(req.headers['content-length']) > MAX_BYTES) {
      res.writeHead(413, { Connection: 'close' }).end('{}');
      return;
    }
    void handleSecure(req, res).catch(() => {
      if (!res.destroyed) res.writeHead(500).end('{}');
    });
  });
  server.maxConnections = MAX_CONNECTIONS;
  server.requestTimeout = TIMEOUT_MS;
  server.headersTimeout = TIMEOUT_MS;
  // Node's HTTP agent reserves 1 s from the advertised idle timeout before reusing a socket.
  server.keepAliveTimeout = 2000;
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(options.port ?? 0, '0.0.0.0', () => {
      server.off('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Vista server did not bind');
  return {
    port: address.port,
    endpoints: [...localAddresses(), '127.0.0.1'].map((host) => `http://${host}:${address.port}`),
    close: async () => {
      closed = true;
      server.closeAllConnections();
      await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
    },
  };
}

/**
 * Starts a Vista server and advertises it for discovery until it is closed. A server whose
 * discovery cannot start is closed again, so discovery never outlives its server.
 */
export async function createVistaHost(options: VistaServerOptions): Promise<VistaServer> {
  const server = await createVistaServer(options);
  let discovery: { close(): void };
  try {
    discovery = createVistaDiscovery(options.identity, server.port);
  } catch (error) {
    await server.close();
    throw error;
  }
  return {
    port: server.port,
    endpoints: server.endpoints,
    close: async () => {
      discovery.close();
      await server.close();
    },
  };
}
