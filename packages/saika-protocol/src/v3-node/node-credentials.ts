// SPDX-License-Identifier: MIT
import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import type { ConnectionOptions } from 'node:tls';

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
  const [ca, cert, key, bearer] = await Promise.all(
    [files.caFile, files.certificateFile, files.keyFile, files.bearerTokenFile].map((file) =>
      readFile(resolve(dirname(enrollmentFile), file)),
    ),
  );
  const certificate = new X509Certificate(cert!);
  const token = bearer!.toString('utf8').trim();
  if (!/^[A-Za-z0-9._~-]{32,512}$/.test(token)) throw new Error('Invalid local bearer credential.');
  return { ca: ca!, cert: cert!, key: key!, certificate, token };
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
