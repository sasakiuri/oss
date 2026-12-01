// SPDX-License-Identifier: MIT
import { createHash, X509Certificate } from 'node:crypto';
import { checkServerIdentity, type ConnectionOptions } from 'node:tls';

export function certificatePublicKeySha256(certificate: Buffer | string): string {
  const key = new X509Certificate(certificate).publicKey.export({ type: 'spki', format: 'der' });
  return createHash('sha256').update(key).digest('hex');
}

export function checkClientCertificateTime(certificate: X509Certificate) {
  const now = Date.now();
  if (now >= Date.parse(certificate.validTo))
    throw new Error(
      'The desk client certificate has expired. Renew the certificate and enroll the replacement before retrying.',
    );
  if (now < Date.parse(certificate.validFrom))
    throw new Error(
      'The desk client certificate is not yet valid. Check the desk clock and the certificate start time.',
    );
}

export function peerCertificateTimeProblem(error: NodeJS.ErrnoException): Error | undefined {
  if (error.code === 'CERT_HAS_EXPIRED')
    return new Error(
      'The Node certificate or its issuing certificate has expired. Ask the Node administrator to renew it before retrying.',
      { cause: error },
    );
  if (error.code === 'CERT_NOT_YET_VALID')
    return new Error(
      'The Node certificate or its issuing certificate is not yet valid. Check the desk clock and the certificate start time.',
      { cause: error },
    );
  if (
    error.code === 'ERR_SSL_SSLV3_ALERT_CERTIFICATE_EXPIRED' ||
    error.code === 'ERR_SSL_TLSV1_ALERT_CERTIFICATE_EXPIRED'
  )
    return new Error(
      'The Node rejected an expired desk client certificate chain. Renew the credentials and check the desk enrollment.',
      { cause: error },
    );
  return undefined;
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
