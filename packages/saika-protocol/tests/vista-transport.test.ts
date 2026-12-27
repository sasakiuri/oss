// SPDX-License-Identifier: Apache-2.0
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { Readable } from 'node:stream';

import { describe, expect, it, vi } from 'vitest';

import { createVistaServer, requestVista } from '../src/vista-node';
import { MAX_BYTES, readBounded, SECURE_PATH } from '../src/vista-node/transport';

describe('Vista message reads', () => {
  it('rejects an oversized declared body before waiting for its contents and keeps serving valid requests', async () => {
    const handle = vi.fn(() => 'ok');
    const secret = 's'.repeat(32);
    const server = await createVistaServer({
      identity: { protocolVersion: 1, sourceId: 'lane', bootId: 'boot', kind: 'lane', name: 'Lane 1' },
      secret,
      handle,
    });
    const endpoint = `http://127.0.0.1:${server.port}`;
    try {
      const response = await new Promise<number | undefined>((resolve, reject) => {
        const req = request(
          new URL(SECURE_PATH, endpoint),
          {
            method: 'POST',
            headers: { 'Content-Length': MAX_BYTES + 1 },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.once('error', reject);
        req.end();
      });
      expect(response).toBe(413);
      expect(handle).not.toHaveBeenCalled();
      await expect(requestVista(endpoint, secret, 'GET', '/vista/v1/catalog')).resolves.toBe('ok');
      expect(handle).toHaveBeenCalledTimes(1);
    } finally {
      await server.close();
    }
  });

  it('shares a byte allowance between reads and releases it after completion', async () => {
    const budget = { remaining: 6 };
    let resume!: () => void;
    let notify!: () => void;
    const pending = new Promise<void>((resolve) => {
      resume = resolve;
    });
    const consumed = new Promise<void>((resolve) => {
      notify = resolve;
    });
    async function* chunks() {
      yield Buffer.from('abc');
      notify();
      await pending;
      yield Buffer.from('d');
    }
    const first = readBounded(chunks(), 6, budget);
    await consumed;
    try {
      await expect(readBounded(Readable.from(['12', '34']), 6, budget)).rejects.toThrow('size limit');
      expect(budget.remaining).toBe(3);
      await expect(readBounded(Readable.from(['あ']), 6, budget)).resolves.toBe('あ');
    } finally {
      resume();
      await first;
    }
    expect(await first).toBe('abcd');
    expect(budget.remaining).toBe(6);
  });

  it('counts bytes across chunks and recovers capacity after failed input', async () => {
    const budget = { remaining: 10 };
    await expect(readBounded(Readable.from(['a', 'あ']), 3, budget)).rejects.toThrow('size limit');
    expect(budget.remaining).toBe(10);
    await expect(readBounded(Readable.from([Buffer.from([0xff])]), 3, budget)).rejects.toThrow();
    expect(budget.remaining).toBe(10);
    const bytes = Buffer.from('あ');
    await expect(readBounded(Readable.from([bytes.subarray(0, 1), bytes.subarray(1)]), 3, budget)).resolves.toBe('あ');
    expect(budget.remaining).toBe(10);
  });

  it('decodes exactly one body at a time, preserving a leading BOM and respecting buffer offsets', async () => {
    const bytes = Buffer.from([0xff, 0xef, 0xbb, 0xbf, 0x41, 0xff]);
    await expect(readBounded(Readable.from([bytes.subarray(1, 3)]))).rejects.toThrow();
    await expect(readBounded(Readable.from([]))).resolves.toBe('');
    await expect(readBounded(Readable.from([bytes.subarray(1, 5)]), 4)).resolves.toBe('\uFEFFA');
    await expect(readBounded(Readable.from([bytes.subarray(1, 2), bytes.subarray(2, 5)]), 4)).resolves.toBe('\uFEFFA');
  });

  it('releases capacity when a stream ends with an error', async () => {
    const budget = { remaining: 5 };
    async function* interrupted() {
      yield Buffer.from('abc');
      throw new Error('interrupted');
    }
    await expect(readBounded(Readable.from(interrupted()), 5, budget)).rejects.toThrow('interrupted');
    expect(budget.remaining).toBe(5);
  });

  it('rejects malformed or ambiguous public identities without sending application data', async () => {
    const methods: string[] = [];
    const identity = JSON.stringify({
      protocolVersion: 1,
      sourceId: 'one',
      bootId: 'boot',
      kind: 'lane',
      name: 'Lane 1',
      serverSession: 'a'.repeat(32),
    });
    const server = createServer((req, res) => {
      methods.push(req.method ?? '');
      res.end(methods.length === 1 ? 'private-diagnostic' : '{"sourceId":"other",' + identity.slice(1));
    });
    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing port');
      const read = () => requestVista(`http://127.0.0.1:${address.port}`, 's'.repeat(32), 'GET', '/vista/v1/catalog');
      await expect(read()).rejects.toThrow(new Error('Invalid Vista listener identity'));
      await expect(read()).rejects.toThrow(new Error('Invalid Vista listener identity'));
      expect(methods).toEqual(['GET', 'GET']);
    } finally {
      server.closeAllConnections();
      await server[Symbol.asyncDispose]();
    }
  });
});
