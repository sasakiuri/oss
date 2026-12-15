// SPDX-License-Identifier: MIT
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { nodeRequestOptions, readNodeCredentials } from '../src/v3-node/node-credentials';

const dir = mkdtempSync(join(tmpdir(), 'saika-node-credentials-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, 'keys'));
const fixtures: [string, string][] = [
  ['keys/ca.pem', 'ca'],
  ['keys/client.pem', 'cert'],
  ['keys/client.key', 'key'],
  ['keys/token', ' ' + 'a'.repeat(32) + '\n'],
  ['keys/short', 'a'.repeat(31)],
  ['keys/spaced', 'a'.repeat(16) + ' ' + 'a'.repeat(16)],
];
for (const [name, content] of fixtures) writeFileSync(join(dir, name), content);
const files = (bearerTokenFile = 'keys/token') => ({
  caFile: 'keys/ca.pem',
  certificateFile: 'keys/client.pem',
  keyFile: 'keys/client.key',
  bearerTokenFile,
});

describe('readNodeCredentials', () => {
  it('reads the files relative to the enrollment and trims the bearer token', async () => {
    const credentials = await readNodeCredentials(join(dir, 'desk.json'), files());
    expect(credentials).toEqual({
      ca: Buffer.from('ca'),
      cert: Buffer.from('cert'),
      key: Buffer.from('key'),
      token: 'a'.repeat(32),
    });
  });

  it('refuses a malformed bearer token and passes a missing file on', async () => {
    for (const token of ['keys/short', 'keys/spaced'])
      await expect(readNodeCredentials(join(dir, 'desk.json'), files(token))).rejects.toThrow(
        'Invalid local bearer credential.',
      );
    await expect(readNodeCredentials(join(dir, 'desk.json'), files('keys/missing'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });
});

describe('nodeRequestOptions', () => {
  const credentials = {
    ca: Buffer.from('ca'),
    cert: Buffer.from('cert'),
    key: Buffer.from('key'),
    token: 't'.repeat(32),
  };

  it('authenticates the enrolled principal over TLS 1.2 or later without connection reuse', () => {
    const options = nodeRequestOptions(credentials, { principalId: 'principal' });
    expect(options).toEqual({
      ca: credentials.ca,
      cert: credentials.cert,
      key: credentials.key,
      agent: false,
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      headers: { authorization: 'Bearer ' + 't'.repeat(32), 'If-Saika-Principal': 'principal' },
    });
  });

  it('pins the enrolled server key and refuses an invalid digest', () => {
    expect(
      nodeRequestOptions(credentials, { principalId: 'principal', serverPublicKeySha256: 'a'.repeat(64) }),
    ).toHaveProperty('checkServerIdentity');
    expect(() => nodeRequestOptions(credentials, { principalId: 'principal', serverPublicKeySha256: 'A' })).toThrow(
      'Invalid enrolled Node TLS public key digest.',
    );
  });
});
