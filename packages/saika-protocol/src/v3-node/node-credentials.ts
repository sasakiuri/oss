// SPDX-License-Identifier: MIT
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

import { serverIdentityOptions } from '@sasakiuri/saika-protocol/v3-node/tls-identity';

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
  readonly token: string;
}

/** Reads the credential files an enrollment names. The bearer token must be 32 to 512 URL-safe characters. */
export async function readNodeCredentials(
  enrollmentFile: string,
  files: EnrollmentCredentialFiles,
): Promise<NodeCredentials> {
  const [ca, cert, key, bearer] = await Promise.all(
    [files.caFile, files.certificateFile, files.keyFile, files.bearerTokenFile].map((file) =>
      readFile(resolve(dirname(enrollmentFile), file)),
    ),
  );
  const token = bearer!.toString('utf8').trim();
  if (!/^[A-Za-z0-9._~-]{32,512}$/.test(token)) throw new Error('Invalid local bearer credential.');
  return { ca: ca!, cert: cert!, key: key!, token };
}

/**
 * The TLS and authentication options of every request to Saika Node: the enrolled CA and client certificate,
 * TLS 1.2 or later without connection reuse, the enrolled server key when the enrollment pins one, and the bearer
 * token for the enrolled principal. An invalid pinned key digest is refused here.
 */
export function nodeRequestOptions(
  { ca, cert, key, token }: NodeCredentials,
  enrolled: { readonly principalId: string; readonly serverPublicKeySha256?: unknown },
) {
  return {
    ca,
    cert,
    key,
    agent: false as const,
    minVersion: 'TLSv1.2' as const,
    rejectUnauthorized: true,
    ...serverIdentityOptions(enrolled.serverPublicKeySha256),
    headers: { authorization: 'Bearer ' + token, 'If-Saika-Principal': enrolled.principalId },
  };
}
