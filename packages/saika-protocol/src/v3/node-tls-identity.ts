// SPDX-License-Identifier: MIT
import { createHash, X509Certificate } from 'node:crypto';
import { checkServerIdentity, type ConnectionOptions } from 'node:tls';

export function certificatePublicKeySha256(certificate: Buffer | string): string {
  const key = new X509Certificate(certificate).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(key).digest('hex');
}

export function serverIdentityOptions(expected: unknown): Pick<ConnectionOptions, 'checkServerIdentity'> {
  if (expected === undefined) return {};
  if (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected))
    throw new Error('Invalid enrolled Node TLS public key digest.');
  return {
    checkServerIdentity(host, certificate) {
      const nameError = checkServerIdentity(host, certificate);
      if (nameError) return nameError;
      if (certificatePublicKeySha256(certificate.raw) !== expected)
        return new Error('The Node TLS public key differs from the enrolled key.');
      return undefined;
    },
  };
}
