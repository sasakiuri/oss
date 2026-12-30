// SPDX-License-Identifier: Apache-2.0
import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { channel } from 'node:diagnostics_channel';
import { once } from 'node:events';
import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { createServer, type RequestListener } from 'node:http';
import type { Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import {
  createVistaServer,
  isVistaEndpoint,
  loadVistaCredentials,
  rotateVistaCredentials,
  requestVista,
  type VistaServer,
} from '../src/vista-node';
import { encrypt, keyFor } from '../src/vista-node/envelope';
import { MAX_BYTES, TIMEOUT_MS } from '../src/vista-node/transport';

const identity = {
  protocolVersion: 1 as const,
  sourceId: 'lane-1',
  bootId: 'boot-1',
  kind: 'lane' as const,
  name: 'Lane 1',
};
const secret = randomBytes(32).toString('base64url');
const servers: VistaServer[] = [];
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(servers.splice(0).map((server) => server.close()));
});
const start = async (
  handle: Parameters<typeof createVistaServer>[0]['handle'],
  readSecret: string | (() => string) = secret,
) => {
  const server = await createVistaServer({ identity, secret: readSecret, handle });
  servers.push(server);
  return `http://127.0.0.1:${server.port}`;
};

/** A local peer for responses that a Vista server would never send. */
async function startPeer(listener: RequestListener) {
  const server = createServer(listener);
  onTestFinished(async () => {
    server.closeAllConnections();
    await server[Symbol.asyncDispose]();
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing port');
  return `http://127.0.0.1:${address.port}`;
}

function envelope(overrides: Record<string, unknown> = {}): string {
  const iv = randomBytes(12);
  const aad = Buffer.from('saika-vista/v1');
  const key = createHash('sha256').update(aad).update(secret).digest();
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const value = {
    direction: 'request',
    requestId: randomUUID(),
    timestamp: Date.now(),
    targetId: identity.sourceId,
    method: 'GET',
    path: '/vista/v1/catalog',
    ...overrides,
  };
  const data = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()]);
  return JSON.stringify({
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  });
}

function responseValue(input: string): Record<string, unknown> {
  const value = JSON.parse(input) as { iv: string; tag: string; data: string };
  const aad = Buffer.from('saika-vista/v1');
  const key = createHash('sha256').update(aad).update(secret).digest();
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(value.iv, 'base64'));
  decipher.setAAD(aad);
  decipher.setAuthTag(Buffer.from(value.tag, 'base64'));
  return JSON.parse(
    Buffer.concat([decipher.update(Buffer.from(value.data, 'base64')), decipher.final()]).toString('utf8'),
  ) as Record<string, unknown>;
}

describe('Vista HTTP transport', () => {
  it.each([
    ['http://lane', true],
    ['http://[::1]:1234/', true],
    ['https://lane:1234', false],
    ['http://user:password@lane', false],
    ['http://lane/path', false],
    ['http://lane/?query', false],
    ['http://lane/#fragment', false],
  ] as const)('checks the listener address %s', (url, valid) => {
    expect(isVistaEndpoint(new URL(url))).toBe(valid);
  });

  it('dispatches an unchanged method, path and JSON body and disables HTTP caching', async () => {
    const handle = vi.fn(async () => ({ updated: true }));
    const endpoint = await start(handle);
    const hello = await fetch(`${endpoint}/vista/v1/identity`);
    expect(hello.headers.get('cache-control')).toBe('no-store');
    expect(hello.headers.get('content-type')).toBe('application/json');
    await hello.text();
    const body = { name: '射座', ids: ['1', '2'] };
    const path = '/vista/v1/display/update?mode=preview';
    await expect(requestVista(endpoint, secret, 'POST', path, body)).resolves.toEqual({ updated: true });
    expect(handle).toHaveBeenCalledExactlyOnceWith('POST', path, body);
  });

  it('keeps the exact JSON envelope for all three Base64 padding lengths', () => {
    const key = keyFor(secret);
    for (const suffix of ['', 'x', 'xy']) {
      const value = { label: 'Lane "1"\n🏆' + suffix };
      const wire = encrypt(key, value);
      const { iv, tag, data } = JSON.parse(wire) as { iv: string; tag: string; data: string };
      expect(wire).toBe(JSON.stringify({ iv, tag, data }));
      expect(Buffer.byteLength(wire)).toBe(wire.length);
      expect(responseValue(wire)).toEqual(value);
    }
  });

  it('round-trips a multi-buffer message with Unicode and escaped text in both directions', async () => {
    const endpoint = await start((_method, _path, body) => body);
    const body = { description: 'Lane "1"\n射座 🏆'.repeat(8192), count: 60 };
    await expect(requestVista(endpoint, secret, 'POST', '/vista/v1/display/update', body)).resolves.toEqual(body);
  });

  it('reuses a connection across polls while requesting a fresh identity each time', async () => {
    const endpoint = await start(() => 'ok');
    const port = Number(new URL(endpoint).port);
    const requests = channel('http.server.request.start');
    const sockets: Socket[] = [];
    const record = (message: unknown) => {
      const { socket } = message as { socket: Socket };
      if (socket.localPort === port) sockets.push(socket);
    };
    requests.subscribe(record);
    try {
      for (let poll = 0; poll < 2; poll++) {
        await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog')).resolves.toBe('ok');
      }
      expect(sockets).toHaveLength(4);
      expect(new Set(sockets).size).toBe(1);
    } finally {
      requests.unsubscribe(record);
    }
  });

  it('recovers a reset on a reused identity connection without replaying a secure request', async () => {
    const methods: string[] = [];
    const endpoint = await startPeer((req, res) => {
      methods.push(req.method!);
      if (methods.length === 2 || req.method === 'POST') req.destroy();
      else res.end(JSON.stringify({ ...identity, serverSession: randomUUID() }));
    });
    const send = (sourceId: string) =>
      requestVista(endpoint, secret, 'POST', '/vista/v1/display/register', {}, sourceId);
    await expect(send('other-device')).rejects.toThrow('identity rejected');
    await expect(send(identity.sourceId)).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(methods).toEqual(['GET', 'GET', 'GET', 'POST']);
    await expect(send(identity.sourceId)).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(methods.slice(4)).toEqual(['GET', 'POST']);
  });

  it('rejects a response to another request from the same peer and session', async () => {
    const serverSession = randomUUID();
    const endpoint = await startPeer((req, res) => {
      if (req.method === 'GET') {
        res.end(JSON.stringify({ ...identity, serverSession }));
        return;
      }
      req.resume();
      res.end(
        envelope({
          direction: 'response',
          serverSession,
          sourceId: identity.sourceId,
          requestId: 'another-request',
          response: { ok: true, value: 'unrelated' },
        }),
      );
    });
    await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog')).rejects.toThrow(
      'Vista response identity mismatch',
    );
  });

  it.each([
    ['PUT', '/vista/v1/catalog'],
    ['GET', '/vista/v10/catalog'],
    ['POST', '/vista/v1/' + 'x'.repeat(4096)],
  ])('rejects invalid %s routes before dispatch', async (method, path) => {
    const handle = vi.fn();
    const endpoint = await start(handle);
    await expect(requestVista(endpoint, secret, method, path)).rejects.toThrow('Vista pairing or identity rejected');
    expect(handle).not.toHaveBeenCalled();
  });

  it('keeps application errors bounded and reports HTTP failures separately', async () => {
    const handle = vi
      .fn()
      .mockRejectedValueOnce(new Error('A'.repeat(1025)))
      .mockRejectedValueOnce({ message: 'internal detail' })
      .mockResolvedValueOnce(1n);
    const endpoint = await start(handle);
    const request = () => requestVista(endpoint, secret, 'GET', '/vista/v1/catalog');
    await expect(request()).rejects.toEqual(new Error('A'.repeat(1024)));
    await expect(request()).rejects.toEqual(new Error('Vista request failed'));
    await expect(request()).rejects.toThrow('Vista transport failed (500)');
  });

  it('checks the encoded request size before sending a large display frame', async () => {
    const handle = vi.fn(() => 'ok');
    const endpoint = await start(handle);
    const path = '/vista/v1/display/frame';
    const text = 'あ'.repeat(MAX_BYTES / 4);
    await expect(requestVista(endpoint, secret, 'POST', path, text)).rejects.toThrow(
      'Vista message exceeds size limit',
    );
    expect(handle).not.toHaveBeenCalled();
    await expect(requestVista(endpoint, secret, 'POST', path, '次')).resolves.toBe('ok');
    expect(handle).toHaveBeenCalledExactlyOnceWith('POST', path, '次');
  });

  it('rejects a response that exceeds the wire limit after encoding and keeps serving', async () => {
    // The value fits as text, but base64 and the rest of the envelope put the response over the limit.
    const handle = vi
      .fn()
      .mockReturnValueOnce('x'.repeat((MAX_BYTES * 3) / 4))
      .mockReturnValue('ok');
    const endpoint = await start(handle);
    const request = () => requestVista(endpoint, secret, 'GET', '/vista/v1/catalog');
    await expect(request()).rejects.toThrow('Vista transport failed (413)');
    await expect(request()).resolves.toBe('ok');
  });

  it('closes a late response without closing the listener', async () => {
    const handle = vi
      .fn(() => 'ok')
      .mockImplementationOnce(() => {
        vi.advanceTimersByTime(TIMEOUT_MS);
        return 'late';
      });
    const endpoint = await start(handle);
    const hello = (await (await fetch(`${endpoint}/vista/v1/identity`)).json()) as { serverSession: string };
    // Use a separate HTTP client so the server deadline is the only Vista timeout in play.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const body = envelope({ serverSession: hello.serverSession });
    await expect(fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body })).rejects.toThrow();
    expect(handle).toHaveBeenCalledOnce();
    vi.useRealTimers();
    await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog')).resolves.toBe('ok');
  });

  it('does not dispatch if the pairing changes between validation and the application call', async () => {
    const current = vi.fn(() => secret);
    const handle = vi.fn(() => 'ok');
    const endpoint = await start(handle, current);
    const replacement = randomBytes(32).toString('base64url');
    // Keep the original pairing while reading and validating the message, then rotate it.
    current.mockReturnValueOnce(secret).mockReturnValueOnce(secret).mockReturnValue(replacement);
    await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog')).rejects.toThrow(
      'Vista pairing or identity rejected',
    );
    expect(handle).not.toHaveBeenCalled();
    await expect(requestVista(endpoint, replacement, 'GET', '/vista/v1/catalog')).resolves.toBe('ok');
    expect(handle).toHaveBeenCalledOnce();
  });

  it('discards an in-flight response when the pairing changes during dispatch', async () => {
    let current = secret;
    const endpoint = await start(
      () => {
        current = randomBytes(32).toString('base64url');
        return 'private response';
      },
      () => current,
    );
    await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog')).rejects.toThrow(
      'Vista pairing or identity rejected',
    );
  });

  it('checks identity size and challenge before sending a body', async () => {
    const methods: (string | undefined)[] = [];
    const endpoint = await startPeer((req, res) => {
      methods.push(req.method);
      if (methods.length === 1) res.end('あ'.repeat(3000));
      else res.end(JSON.stringify({ ...identity, serverSession: 'short' }));
    });
    const request = () => requestVista(endpoint, secret, 'POST', '/vista/v1/display');
    await expect(request()).rejects.toThrow('Vista message exceeds size limit');
    await expect(request()).rejects.toThrow('Invalid Vista listener challenge');
    expect(methods).toEqual(['GET', 'GET']);
  });

  it.each([
    { correction: -60_000, elapsed: TIMEOUT_MS, send: false },
    { correction: 60_000, elapsed: 100, send: true },
  ])('keeps the shared deadline across a $correction ms clock correction', async ({ correction, elapsed, send }) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const timer = vi.spyOn(performance, 'now').mockReturnValue(0);
    const methods: (string | undefined)[] = [];
    try {
      const endpoint = await startPeer((req, res) => {
        methods.push(req.method);
        if (req.method === 'POST') {
          req.resume();
          res.writeHead(503).end();
          return;
        }
        vi.setSystemTime(Date.now() + correction);
        timer.mockReturnValue(elapsed);
        res.end(JSON.stringify({ ...identity, serverSession: randomUUID() }));
      });
      const request = requestVista(endpoint, secret, 'POST', '/vista/v1/display');
      await expect(request).rejects.toThrow(send ? 'Vista transport failed (503)' : 'Vista request timed out');
      expect(methods).toEqual(send ? ['GET', 'POST'] : ['GET']);
    } finally {
      timer.mockRestore();
    }
  });

  it.each(['short', ' '.repeat(32), 'x'.padEnd(32), 'a'.repeat(257), 'a'.repeat(32) + '\u0000'])(
    'rejects an invalid pairing before binding a listener or contacting a peer (#%#)',
    async (invalid) => {
      await expect(start(vi.fn(), invalid)).rejects.toThrow('Invalid Vista pairing secret');
      await expect(requestVista('http://127.0.0.1:1', invalid, 'GET', '/vista/v1/catalog')).rejects.toThrow(
        'Invalid Vista pairing secret',
      );
    },
  );
});

describe('Vista LAN authorization', () => {
  it('rejects an incomplete envelope before dispatch and accepts the next complete request', async () => {
    const handle = vi.fn(() => 'ok');
    const endpoint = await start(handle);
    const response = await fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body: '{}' });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({});
    expect(handle).not.toHaveBeenCalled();
    await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog')).resolves.toBe('ok');
  });

  it('publishes only public identity and encrypts authenticated response data', async () => {
    const value = { privateName: 'Private athlete 選手 🏆', shots: [10.9] };
    const endpoint = await start(() => value);
    const hello = (await (await fetch(`${endpoint}/vista/v1/identity`)).json()) as { serverSession: string };
    expect(hello).toEqual({ ...identity, serverSession: expect.any(String) });
    expect((await fetch(`${endpoint}/vista/v1/catalog`)).status).toBe(404);
    expect(await requestVista(endpoint, secret, 'GET', '/vista/v1/catalog', undefined, 'lane-1')).toEqual(value);
    const response = await fetch(`${endpoint}/vista/v1/secure`, {
      method: 'POST',
      body: envelope({ serverSession: hello.serverSession }),
    });
    expect(response.status).toBe(200);
    const raw = await response.text();
    expect(response.headers.get('content-length')).toBe(String(Buffer.byteLength(raw)));
    expect(responseValue(raw).response).toEqual({ ok: true, value });
    expect(raw).not.toContain('Private athlete');
    expect(raw).not.toContain(secret);
  });

  it('rejects wrong pairing, wrong stable identity, replay and reflected envelopes', async () => {
    const handle = vi.fn(() => 'ok');
    const endpoint = await start(handle);
    await expect(requestVista(endpoint, 'x'.repeat(43), 'GET', '/vista/v1/catalog')).rejects.toThrow('rejected');
    await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog', undefined, 'other-device')).rejects.toThrow(
      'rejected',
    );
    const { serverSession } = (await (await fetch(`${endpoint}/vista/v1/identity`)).json()) as {
      serverSession: string;
    };
    const payload = envelope({ serverSession });
    const send = (body: string) => fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body });
    const valid = await send(payload);
    expect(valid.status).toBe(200);
    const response = await valid.text();
    expect((await send(payload)).status).toBe(401);
    expect((await send(response)).status).toBe(401);
    expect(handle).toHaveBeenCalledTimes(1);
  });

  it('keeps accepted requests consumed across wall clock corrections', async () => {
    const handle = vi.fn(() => 'ok');
    const endpoint = await start(handle);
    const { serverSession } = (await (await fetch(`${endpoint}/vista/v1/identity`)).json()) as {
      serverSession: string;
    };
    const payload = envelope({ serverSession, method: 'POST', path: '/vista/v1/display/update' });
    const send = (body: string) => fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body });
    expect((await send(payload)).status).toBe(200);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 120_000);
    try {
      expect((await send(envelope({ serverSession }))).status).toBe(200);
    } finally {
      clock.mockRestore();
    }
    expect((await send(payload)).status).toBe(401);
    expect(handle).toHaveBeenCalledTimes(2);
  });

  it('overlaps listener challenges for in-flight requests but expires them before request history can be lost', async () => {
    const handle = vi.fn(() => 'ok');
    const elapsed = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const endpoint = await start(handle);
      const challenge = async () => {
        const hello = await fetch(`${endpoint}/vista/v1/identity`);
        return ((await hello.json()) as { serverSession: string }).serverSession;
      };
      const send = (serverSession: string) =>
        fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body: envelope({ serverSession }) });
      const first = await challenge();
      elapsed.mockReturnValue(29_999);
      expect(await challenge()).toBe(first);
      elapsed.mockReturnValue(30_000);
      const second = await challenge();
      expect(second).not.toBe(first);
      const overlap = await send(first);
      expect(overlap.status).toBe(200);
      expect(responseValue(await overlap.text()).serverSession).toBe(first);
      elapsed.mockReturnValue(60_000);
      expect((await send(first)).status).toBe(401);
      expect((await send(second)).status).toBe(200);
      const third = await challenge();
      expect(third).not.toBe(second);
      elapsed.mockReturnValue(120_001);
      expect((await send(third)).status).toBe(401);
      expect((await send(await challenge())).status).toBe(200);
      expect(handle).toHaveBeenCalledTimes(3);
    } finally {
      elapsed.mockRestore();
    }
  });

  it.each([-60_000, 60_000])(
    'diagnoses authenticated clock skew of %i ms without executing the request',
    async (skew) => {
      const handle = vi.fn(() => 'ok');
      const endpoint = await start(handle);
      const { serverSession } = (await (await fetch(`${endpoint}/vista/v1/identity`)).json()) as {
        serverSession: string;
      };
      const requestId = randomUUID();
      const payload = envelope({ serverSession, requestId, timestamp: Date.now() + skew });
      const response = await fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body: payload });
      expect(response.status).toBe(200);
      const raw = await response.text();
      expect(raw).not.toContain('clocks');
      expect(responseValue(raw)).toEqual({
        direction: 'response',
        serverSession,
        requestId,
        sourceId: identity.sourceId,
        response: {
          ok: false,
          error: 'Vista request expired or device clocks are out of sync. Synchronize both PCs and retry.',
        },
      });
      expect(handle).not.toHaveBeenCalled();
      expect((await fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body: payload })).status).toBe(401);
      expect(await requestVista(endpoint, secret, 'GET', '/vista/v1/catalog', undefined, identity.sourceId)).toBe('ok');
      expect(handle).toHaveBeenCalledTimes(1);
    },
  );

  it('rotates pairing without accepting the old key and preserves application allowlists', async () => {
    let current = secret;
    const endpoint = await start(
      (method, path) => {
        if (method !== 'GET' || path !== '/vista/v1/catalog') throw new Error('Read-only source');
        return 'ok';
      },
      () => current,
    );
    await expect(requestVista(endpoint, secret, 'POST', '/vista/v1/start')).rejects.toThrow('Read-only');
    current = randomBytes(32).toString('base64url');
    await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog')).rejects.toThrow('rejected');
    expect(await requestVista(endpoint, current, 'GET', '/vista/v1/catalog')).toBe('ok');
  });

  it('rejects URL credentials and reuses private persisted device identity', async () => {
    await expect(requestVista('http://secret@127.0.0.1:1', secret, 'GET', '/vista/v1/catalog')).rejects.toThrow(
      'endpoint',
    );
    const directory = mkdtempSync(join(tmpdir(), 'vista-credentials-'));
    try {
      const file = join(directory, 'pairing.json');
      const original = loadVistaCredentials(file);
      expect(loadVistaCredentials(file)).toEqual(original);
      expect(JSON.parse(readFileSync(file, 'utf8'))).toEqual(original);
      const rotated = rotateVistaCredentials(file);
      expect(rotated.sourceId).toBe(original.sourceId);
      expect(rotated.secret).not.toBe(original.secret);
      expect(loadVistaCredentials(file)).toEqual(rotated);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
  it.skipIf(process.platform === 'win32')('restricts persisted credentials to the owner', () => {
    const directory = mkdtempSync(join(tmpdir(), 'vista-credentials-mode-'));
    try {
      const file = join(directory, 'pairing.json');
      loadVistaCredentials(file);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      chmodSync(file, 0o644);
      loadVistaCredentials(file);
      expect(statSync(file).mode & 0o777).toBe(0o600);
      rotateVistaCredentials(file);
      expect(statSync(file).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('rejects captured mutation ciphertext after listener restart even with an unchanged bootId and secret', async () => {
    const originalHandle = vi.fn(() => 'removed');
    const endpoint = await start(originalHandle);
    const { serverSession } = (await (await fetch(`${endpoint}/vista/v1/identity`)).json()) as {
      serverSession: string;
    };
    const payload = envelope({ serverSession, method: 'POST', path: '/vista/v1/display/remove' });
    expect((await fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body: payload })).status).toBe(200);
    const original = servers.pop()!;
    await original.close();
    const replacementHandle = vi.fn(() => 'removed');
    const replacement = await createVistaServer({ identity, secret, port: original.port, handle: replacementHandle });
    servers.push(replacement);
    const hello = (await (await fetch(`${endpoint}/vista/v1/identity`)).json()) as { serverSession: string };
    expect(hello.serverSession).not.toBe(serverSession);
    expect((await fetch(`${endpoint}/vista/v1/secure`, { method: 'POST', body: payload })).status).toBe(401);
    expect(replacementHandle).not.toHaveBeenCalled();
    expect(await requestVista(endpoint, secret, 'POST', '/vista/v1/display/remove')).toBe('removed');
    expect(replacementHandle).toHaveBeenCalledTimes(1);
  });
});
