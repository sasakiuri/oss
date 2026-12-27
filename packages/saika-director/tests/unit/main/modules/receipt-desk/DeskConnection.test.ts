// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { DeskConnection, NodeProblem } from '@/main/modules/receipt-desk/DeskConnection';

import { capabilities, otherId, personId, principalId, profileId, useDeskNode } from './deskFixtures';

const desk = useDeskNode();
const { enrollment, context } = desk;
const open = (filename = enrollment(), expected?: Parameters<typeof DeskConnection.open>[2], ballot = false) =>
  DeskConnection.open(filename, principalId, expected, ballot);

describe('DeskConnection enrollment', () => {
  it('reads the enrollment and its credentials relative to the enrollment file', async () => {
    const connection = await open(enrollment({ profileId, extra: 'ignored' }));
    expect(connection.context).toEqual({ ...context(), profileId });
    expect(connection.personId).toBeUndefined();
  });

  it('rejects a missing or malformed enrollment', async () => {
    await expect(open(join(desk.dir, 'missing.json'))).rejects.toThrow(
      'The records desk enrollment is missing or invalid.',
    );
    writeFileSync(join(desk.dir, 'broken.json'), '{');
    await expect(open(join(desk.dir, 'broken.json'))).rejects.toThrow(
      'The records desk enrollment is missing or invalid.',
    );
    await expect(open(enrollment({ keyFile: '' }))).rejects.toThrow(
      'The records desk enrollment is missing or invalid.',
    );
  });

  it('applies the Node record limits and rejects duplicate or malformed fields before loading credentials', async () => {
    const file = enrollment();
    const valid = readFileSync(file, 'utf8').trim();
    for (const input of [
      `{"principal\\u0049d":"${otherId}",${valid.slice(1)}`,
      Buffer.from(`{"label":"\u00ff",${valid.slice(1)}`, 'latin1'),
      valid.padEnd(256 * 1024 + 1),
    ]) {
      writeFileSync(file, input);
      await expect(open(file)).rejects.toThrow('The records desk enrollment is missing or invalid.');
    }
    expect(desk.node.requests).toEqual([]);
  });

  it.each([
    'http://127.0.0.1:1',
    'https://user@127.0.0.1:1',
    'https://user:secret@127.0.0.1:1',
    'https://127.0.0.1:1/api',
    'https://127.0.0.1:1/?a=1',
    'https://127.0.0.1:1/#part',
  ])('accepts only a bare HTTPS origin, not %s', async (origin) => {
    await expect(open(enrollment({ origin }))).rejects.toThrow('Set an HTTPS origin in the records desk enrollment.');
  });

  it('requires the signed-in Director account to be the enrolled principal', async () => {
    await expect(DeskConnection.open(enrollment(), otherId)).rejects.toThrow(
      'Sign in with the Director account enrolled for this records desk.',
    );
  });

  it('refuses an enrollment that changed since the desk connected', async () => {
    const message = 'Records desk enrollment changed. Reconnect before continuing.';
    for (const change of [
      { origin: 'https://127.0.0.1:1' },
      { serverPublicKeySha256: '0'.repeat(64) },
      { meetId: otherId },
      { workspaceId: otherId },
    ])
      await expect(open(enrollment(), { ...context(), ...change })).rejects.toThrow(message);
    await expect(open(enrollment({ profileId }), { ...context(), profileId: otherId })).rejects.toThrow(message);
    // A profile is compared only when both sides name one; the connected profile is used.
    const connected = await open(enrollment(), { ...context(), profileId });
    expect(connected.context.profileId).toBe(profileId);
  });

  it('requires the enrolled voter for the ballot desk and keeps it unchanged', async () => {
    await expect(open(enrollment(), undefined, true)).rejects.toThrow();
    const ballot = await open(enrollment({ personId }), undefined, true);
    expect(ballot.personId).toBe(personId);
    await expect(open(enrollment({ personId }), { ...context(), personId: otherId }, true)).rejects.toThrow(
      'The enrolled voter changed. Reconnect.',
    );
    expect((await open(enrollment({ personId }))).personId).toBeUndefined();
  });

  it('rejects missing credentials and a malformed bearer token', async () => {
    const message = 'The local records desk credentials are unavailable.';
    await expect(open(enrollment({ caFile: 'missing.pem' }))).rejects.toThrow(message);
    writeFileSync(join(desk.dir, 'short-token'), 'short');
    await expect(open(enrollment({ bearerTokenFile: 'short-token' }))).rejects.toThrow(message);
    rmSync(join(desk.dir, 'short-token'));
  });
});

describe('DeskConnection exchange', () => {
  it('reads over mutual TLS with the enrolled identity headers', async () => {
    desk.node.serve(() => ({ json: { value: 1 } }));
    const connection = await open(enrollment({ profileId, personId }), undefined, true);
    await expect(connection.exchange('/api/v3/resources/cases?limit=8')).resolves.toEqual({ value: 1 });
    expect(desk.node.requests).toEqual([
      expect.objectContaining({
        method: 'GET',
        path: '/api/v3/resources/cases?limit=8',
        body: undefined,
        headers: expect.objectContaining({
          authorization: 'Bearer ' + 'a'.repeat(40),
          'if-saika-principal': principalId,
          'if-saika-profile': profileId,
          'if-saika-person': personId,
          accept: 'application/json',
        }),
      }),
    ]);
  });

  it('omits the profile and person headers when the enrollment has none', async () => {
    desk.node.serve(() => ({ json: {} }));
    await (await open()).exchange('/api/v3/capabilities');
    expect(desk.node.requests[0]!.headers).not.toHaveProperty('if-saika-profile');
    expect(desk.node.requests[0]!.headers).not.toHaveProperty('if-saika-person');
  });

  it('refuses a Node whose TLS key differs from the enrolled key', async () => {
    desk.node.serve(() => ({ json: {} }));
    const connection = await open(enrollment({ serverPublicKeySha256: '0'.repeat(64) }));
    await expect(connection.exchange('/api/v3/capabilities')).rejects.toThrow(
      'Could not reach the records desk over authenticated HTTPS.',
    );
    expect(desk.node.requests).toEqual([]);
  });

  it('rejects an unexpected content type, an oversized body and invalid JSON', async () => {
    const connection = await open();
    desk.node.serve(() => ({ bytes: Buffer.from('{}'), type: 'text/plain' }));
    await expect(connection.exchange('/a')).rejects.toThrow('Records desk request was declined (HTTP 200).');
    desk.node.serve(() => ({ status: 409, bytes: Buffer.from('{}'), type: 'text/html' }));
    await expect(connection.exchange('/a')).rejects.toThrow('Records desk request was declined (HTTP 409).');
    desk.node.serve(() => ({ bytes: Buffer.from('"' + 'x'.repeat(262_144) + '"') }));
    await expect(connection.exchange('/a')).rejects.toThrow('Records desk response was too large.');
    desk.node.serve(() => ({ bytes: Buffer.from('{') }));
    await expect(connection.exchange('/a')).rejects.toThrow('The records desk returned invalid JSON.');
  });

  it.each([
    [
      503,
      'STORAGE_FAULT',
      'Ledger storage is unavailable (STORAGE_FAULT). Check the saved record after storage is restored.',
    ],
    [
      403,
      'ACCESS_DENIED',
      'Records desk request was declined (HTTP 403). Check the enrollment for this certificate and account before retrying.',
    ],
    [412, 'PROFILE_CHANGED', 'The records desk profile changed. Reconnect and review the filing again.'],
    [409, 'CASE_REVISION_MISMATCH', 'Records desk request was declined (HTTP 409).'],
    [503, 'CAPABILITY_UNAVAILABLE', 'Records desk request was declined (HTTP 503).'],
  ])('maps problem %i %s to its message', async (status, code, message) => {
    desk.node.serve(() => ({ status, json: { code, message: 'ignored' } }));
    const failure = await (await open()).exchange('/a').catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(NodeProblem);
    expect(failure).toMatchObject({ status, code, message });
  });

  it('reports a problem without a code as UNKNOWN', async () => {
    desk.node.serve(() => ({ status: 500, json: { message: 'no code' } }));
    await expect((await open()).exchange('/a')).rejects.toMatchObject({ status: 500, code: 'UNKNOWN' });
  });

  it('checks the digest of a ledger blob before parsing it', async () => {
    const bytes = Buffer.from('{"entry":1}');
    const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    desk.node.serve(() => ({ bytes, type: 'application/octet-stream' }));
    const connection = await open();
    await expect(connection.exchange('/api/v3/blobs/x', undefined, digest)).resolves.toEqual({ entry: 1 });
    expect(desk.node.requests[0]!.headers.accept).toBe('application/octet-stream');
    await expect(connection.exchange('/api/v3/blobs/x', undefined, 'sha256:' + '0'.repeat(64))).rejects.toThrow(
      'The history content digest does not match the ledger.',
    );
    desk.node.serve(() => ({ json: { entry: 1 } }));
    await expect(connection.exchange('/api/v3/blobs/x', undefined, digest)).rejects.toThrow(
      'Records desk request was declined (HTTP 200).',
    );
  });

  it('posts a command as JSON and checks the profile first when the desk has one', async () => {
    desk.node.serve(({ path }) => ({ json: path === '/api/v3/capabilities' ? capabilities() : { ok: true } }));
    const command = { commandId: otherId } as never;
    await expect((await open()).exchange('/api/v3/commands', command)).resolves.toEqual({ ok: true });
    expect(desk.node.requests.map(({ method, path }) => method + ' ' + path)).toEqual(['POST /api/v3/commands']);
    expect(desk.node.requests[0]).toMatchObject({
      body: { commandId: otherId },
      headers: { 'content-type': 'application/json' },
    });

    desk.node.requests.length = 0;
    await (await open(enrollment({ profileId }))).exchange('/api/v3/commands', command);
    expect(desk.node.requests.map(({ method, path }) => method + ' ' + path)).toEqual([
      'GET /api/v3/capabilities',
      'POST /api/v3/commands',
    ]);

    desk.node.requests.length = 0;
    desk.node.serve(() => ({ json: capabilities({ profileId: otherId }) }));
    await expect((await open(enrollment({ profileId }))).exchange('/api/v3/commands', command)).rejects.toMatchObject({
      status: 412,
      code: 'PROFILE_CHANGED',
    });
    expect(desk.node.requests.map(({ path }) => path)).toEqual(['/api/v3/capabilities']);
  });
});

describe('DeskConnection capabilities', () => {
  it('returns the capabilities of the enrolled identity', async () => {
    desk.node.serve(() => ({ json: capabilities({ personId }) }));
    await expect((await open(enrollment({ personId }), undefined, true)).capabilities()).resolves.toEqual(
      capabilities({ personId }),
    );
  });

  it('refuses capabilities of another workspace, meet, principal or voter', async () => {
    const message = 'The authenticated records desk differs from the local enrollment.';
    for (const change of [{ workspaceId: otherId }, { meetId: otherId }, { principalId: otherId }]) {
      desk.node.serve(() => ({ json: capabilities(change) }));
      await expect((await open()).capabilities()).rejects.toThrow(message);
    }
    desk.node.serve(() => ({ json: capabilities({ personId: otherId }) }));
    await expect((await open(enrollment({ personId }), undefined, true)).capabilities()).rejects.toThrow(message);
  });

  it('reports a changed profile as PROFILE_CHANGED', async () => {
    desk.node.serve(() => ({ json: capabilities({ profileId: otherId }) }));
    await expect((await open(enrollment({ profileId }))).capabilities()).rejects.toMatchObject({
      status: 412,
      code: 'PROFILE_CHANGED',
    });
  });
});
