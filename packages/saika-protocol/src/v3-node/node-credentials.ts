// SPDX-License-Identifier: MIT
import { X509Certificate } from 'node:crypto';
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { ConnectionOptions } from 'node:tls';

const recordLimit = 256 * 1024;
const pemLimit = 1024 * 1024;
const bearerLimit = 4096;

/** Bound the read itself, even if a file grows after it was opened. A pipe must never stall a desk. */
async function readLocalFile(filename: string, limit: number, kind: 'JSON' | 'credential'): Promise<Buffer> {
  const file = await open(filename, constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  try {
    const stat = await file.stat();
    if (!stat.isFile()) throw new Error(`Expected a local ${kind} file.`);
    const tooLarge = () =>
      new Error(
        kind === 'JSON'
          ? 'The local JSON file exceeds the wire size limit.'
          : 'The local credential file exceeds the size limit.',
      );
    if (stat.size > limit) throw tooLarge();
    const bytes = Buffer.alloc(stat.size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset > limit) throw tooLarge();
    if (offset !== stat.size) throw new Error(`The local ${kind} file changed while reading.`);
    return bytes.subarray(0, offset);
  } finally {
    await file.close();
  }
}

/** Read the original bytes of a local v3 record for parseWireJson or digest verification. */
export function readLocalRecord(filename: string): Promise<Buffer> {
  return readLocalFile(filename, recordLimit, 'JSON');
}

/** The credential files of a desk enrollment, named relative to the enrollment file. */
export interface EnrollmentCredentialFiles {
  readonly caFile: string;
  readonly certificateFile: string;
  readonly keyFile: string;
  readonly bearerTokenFile: string;
}

/** The TLS credentials and bearer token a desk client presents to Saika Node. */
export interface NodeCredentials {
  readonly ca: Buffer;
  readonly cert: Buffer;
  readonly key: Buffer;
  /** The parsed client certificate, for the client's validity check before each request. */
  readonly certificate: X509Certificate;
  readonly token: string;
}

/**
 * Reads the credential files an enrollment names, parses the client certificate and then checks the bearer token,
 * which must be 32 to 512 URL-safe characters.
 */
export async function readNodeCredentials(
  enrollmentFile: string,
  files: EnrollmentCredentialFiles,
): Promise<NodeCredentials> {
  const read = (file: string, limit = pemLimit) =>
    readLocalFile(resolve(dirname(enrollmentFile), file), limit, 'credential');
  const [ca, cert, key, bearer] = await Promise.all([
    read(files.caFile),
    read(files.certificateFile),
    read(files.keyFile),
    read(files.bearerTokenFile, bearerLimit),
  ]);
  const certificate = new X509Certificate(cert);
  const token = bearer.toString('utf8').trim();
  if (!/^[A-Za-z0-9._~-]{32,512}$/.test(token)) throw new Error('Invalid local bearer credential.');
  return { ca, cert, key, certificate, token };
}

/**
 * The TLS and authentication options of every request to Saika Node: the enrolled CA and client certificate,
 * TLS 1.2 or later without connection reuse, the server identity check (`serverIdentityOptions` of the enrolled
 * key) and the bearer token for the enrolled principal.
 */
export function nodeRequestOptions(
  { ca, cert, key, token }: NodeCredentials,
  principalId: string,
  identity: Pick<ConnectionOptions, 'checkServerIdentity'>,
) {
  return {
    ca,
    cert,
    key,
    agent: false as const,
    minVersion: 'TLSv1.2' as const,
    rejectUnauthorized: true,
    ...identity,
    headers: { authorization: 'Bearer ' + token, 'If-Saika-Principal': principalId },
  };
}
