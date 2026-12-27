// SPDX-License-Identifier: Apache-2.0
import { readFileSync, writeFileSync } from 'node:fs';
import type { RequestOptions } from 'node:https';
import { join } from 'node:path';

import { afterEach, describe, expect, it, vi } from 'vitest';

import { DeskConnection } from '@/main/modules/receipt-desk/DeskConnection';

import { capabilities, personId, principalId, profileId, useDeskNode } from './deskFixtures';

const sent = vi.hoisted(() => [] as { url: string; options: RequestOptions }[]);
vi.mock('node:https', async (importOriginal) => {
  const https = await importOriginal<typeof import('node:https')>();
  return {
    ...https,
    request: (url: URL, options: RequestOptions, callback: never) => {
      sent.push({ url: String(url), options });
      return https.request(url, options, callback);
    },
  };
});

const desk = useDeskNode();

describe('DeskConnection request options', () => {
  afterEach(() => {
    sent.length = 0;
    vi.restoreAllMocks();
  });

  it('accepts only local resource paths before attaching authorization headers', async () => {
    desk.node.serve(() => ({ json: {} }));
    const connection = await DeskConnection.open(desk.enrollment(), principalId);
    const host = new URL(desk.node.origin).host;
    for (const path of [desk.node.origin + '/a', '//' + host + '/a', '/\\' + host + '/a', '/a#fragment', '/a\nb']) {
      await expect(connection.exchange(path)).rejects.toThrow('Invalid records desk request path.');
    }
    expect(sent).toEqual([]);
  });

  it('sends every request over pinned mutual TLS with the enrolled identity and a 10 second timeout', async () => {
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    desk.node.serve(({ path }) => ({
      json: path === '/api/v3/capabilities' ? capabilities({ personId }) : { ok: true },
    }));
    const connection = await DeskConnection.open(
      desk.enrollment({ profileId, personId }),
      principalId,
      undefined,
      true,
    );
    await connection.exchange('/api/v3/resources/cases?limit=8');
    await connection.exchange('/api/v3/commands', { commandId: 'command' } as never);
    const read = (name: string) => readFileSync(join(desk.dir, name));
    const [get] = sent;
    expect(get!.url).toBe(desk.node.origin + '/api/v3/resources/cases?limit=8');
    const { checkServerIdentity, signal, ...options } = get!.options;
    expect(typeof checkServerIdentity).toBe('function');
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(options).toEqual({
      method: 'GET',
      ca: read('ca.pem'),
      cert: read('client.pem'),
      key: read('client.key'),
      agent: false,
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      headers: {
        authorization: 'Bearer ' + 'a'.repeat(40),
        'If-Saika-Principal': principalId,
        'If-Saika-Profile': profileId,
        'If-Saika-Person': personId,
        accept: 'application/json',
      },
    });
    // A write reads the capabilities first because the desk has a profile.
    const post = sent.find(({ options: { method } }) => method === 'POST')!;
    expect(Object.keys(post.options.headers!)).toEqual([
      'authorization',
      'If-Saika-Principal',
      'If-Saika-Profile',
      'If-Saika-Person',
      'accept',
      'content-type',
      'content-length',
    ]);
  });

  it('reports an unreadable certificate and a malformed token with the same message', async () => {
    writeFileSync(join(desk.dir, 'broken.pem'), 'not a certificate');
    writeFileSync(join(desk.dir, 'short-token'), 'short');
    for (const files of [
      { certificateFile: 'broken.pem' },
      { bearerTokenFile: 'short-token' },
      { certificateFile: 'broken.pem', bearerTokenFile: 'short-token' },
    ])
      await expect(DeskConnection.open(desk.enrollment(files), principalId)).rejects.toThrow(
        'The local records desk credentials are unavailable.',
      );
  });
});
