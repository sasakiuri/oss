// SPDX-License-Identifier: Apache-2.0
import { X509Certificate } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterAll, describe, expect, it } from 'vitest';

import { nodeRequestOptions, readLocalRecord, readNodeCredentials } from '../src/v3-node/node-credentials';
import { serverIdentityOptions } from '../src/v3-node/tls-identity';

// A public test certificate (no key), valid until 2126.
const certificatePem = [
  '-----BEGIN CERTIFICATE-----',
  'MIIBjDCCATGgAwIBAgIUJ/bNMfumg2ut2ZRSp9SWvSBNC2wwCgYIKoZIzj0EAwIw',
  'GjEYMBYGA1UEAwwPQ3JlZGVudGlhbCB0ZXN0MCAXDTI2MTIxNTE3MjU1MFoYDzIx',
  'MjYxMTIxMTcyNTUwWjAaMRgwFgYDVQQDDA9DcmVkZW50aWFsIHRlc3QwWTATBgcq',
  'hkjOPQIBBggqhkjOPQMBBwNCAAR0b+hwoAgG02E8ydpIcJcq06HIuaRLpiQXo66a',
  '8JXa11f1rOBbtxXCRXc8+rOivW8Rp24BsO/HFUl4z7qt6htpo1MwUTAdBgNVHQ4E',
  'FgQU3dHvgt8FOgSrpSt7Dj8ecQ/BaqwwHwYDVR0jBBgwFoAU3dHvgt8FOgSrpSt7',
  'Dj8ecQ/BaqwwDwYDVR0TAQH/BAUwAwEB/zAKBggqhkjOPQQDAgNJADBGAiEAm9Ox',
  'fpHSqkATvA5ovjjXXTVyk1s+ZAC9/of3YPCuu8YCIQDWGo2KXu7ClmEPgJBqen4l',
  'IyW8IVCaMI7rrIep1ffA8g==',
  '-----END CERTIFICATE-----',
].join('\n');

const dir = mkdtempSync(join(tmpdir(), 'saika-node-credentials-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));
mkdirSync(join(dir, 'keys'));
const fixtures: [string, string][] = [
  ['keys/ca.pem', 'ca'],
  ['keys/client.pem', certificatePem],
  ['keys/broken.pem', 'not a certificate'],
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

describe('readLocalRecord', () => {
  it('accepts exactly one full record and rejects excess bytes and non-files', async () => {
    const file = join(dir, 'record.json');
    const full = Buffer.alloc(256 * 1024, 0x20);
    writeFileSync(file, full);
    expect((await readLocalRecord(file)).equals(full)).toBe(true);
    writeFileSync(file, Buffer.concat([full, Buffer.from('0')]));
    await expect(readLocalRecord(file)).rejects.toThrow('The local JSON file exceeds the wire size limit.');
    await expect(readLocalRecord(dir)).rejects.toThrow();
  });
});

describe('readNodeCredentials', () => {
  it('reads the files relative to the enrollment, parses the certificate and trims the bearer token', async () => {
    const credentials = await readNodeCredentials(join(dir, 'desk.json'), files());
    expect(credentials).toMatchObject({
      ca: Buffer.from('ca'),
      cert: Buffer.from(certificatePem),
      key: Buffer.from('key'),
      token: 'a'.repeat(32),
    });
    expect(credentials.certificate.subject).toBe('CN=Credential test');
  });

  it('refuses a malformed bearer token after the certificate and passes file errors on', async () => {
    for (const token of ['keys/short', 'keys/spaced'])
      await expect(readNodeCredentials(join(dir, 'desk.json'), files(token))).rejects.toThrow(
        'Invalid local bearer credential.',
      );
    await expect(readNodeCredentials(join(dir, 'desk.json'), files('keys/missing'))).rejects.toMatchObject({
      code: 'ENOENT',
    });
    await expect(
      readNodeCredentials(join(dir, 'desk.json'), { ...files('keys/short'), certificateFile: 'keys/broken.pem' }),
    ).rejects.not.toThrow('Invalid local bearer credential.');
  });

  it.each(['caFile', 'certificateFile', 'keyFile', 'bearerTokenFile'] as const)(
    'bounds %s before parsing or trimming its contents',
    async (field) => {
      const path = `keys/oversized-${field}`;
      const content = field === 'bearerTokenFile' ? 'a'.repeat(32) + ' '.repeat(4096) : 'x'.repeat(1024 * 1024 + 1);
      writeFileSync(join(dir, path), content);
      await expect(
        readNodeCredentials(join(dir, 'desk.json'), { ...files(), [field]: path }).then(() => undefined),
      ).rejects.toThrow('The local credential file exceeds the size limit.');
    },
  );
});

describe('nodeRequestOptions', () => {
  const credentials = {
    ca: Buffer.from('ca'),
    cert: Buffer.from('cert'),
    key: Buffer.from('key'),
    certificate: new X509Certificate(certificatePem),
    token: 't'.repeat(32),
  };

  it('authenticates the enrolled principal over TLS 1.2 or later without connection reuse', () => {
    const options = nodeRequestOptions(credentials, 'principal', {});
    expect(options).toEqual({
      ca: credentials.ca,
      cert: credentials.cert,
      key: credentials.key,
      agent: false,
      minVersion: 'TLSv1.2',
      rejectUnauthorized: true,
      headers: { authorization: 'Bearer ' + 't'.repeat(32), 'If-Saika-Principal': 'principal' },
    });
    expect(Object.keys(options.headers)).toEqual(['authorization', 'If-Saika-Principal']);
  });

  it('applies the server identity check it is given', () => {
    const identity = serverIdentityOptions('a'.repeat(64));
    expect(nodeRequestOptions(credentials, 'principal', identity).checkServerIdentity).toBe(
      identity.checkServerIdentity,
    );
  });
});
