// SPDX-License-Identifier: Apache-2.0
import type { X509Certificate } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { checkClientCertificateTime, peerCertificateTimeProblem } from '../src/v3-node/tls-identity';

const certificate = (validFrom: number, validTo: number) =>
  ({ validFrom: new Date(validFrom).toUTCString(), validTo: new Date(validTo).toUTCString() }) as X509Certificate;
const day = 86_400_000;

// Director's records desk and saika-node's office CLI both show these messages.
describe('v3 TLS certificate time checks', () => {
  it('accepts a current client certificate and names an expired or future one without a client role', () => {
    const now = Date.now();
    expect(() => checkClientCertificateTime(certificate(now - day, now + day))).not.toThrow();
    expect(() => checkClientCertificateTime(certificate(now - 2 * day, now - day))).toThrow(
      'The client certificate has expired. Renew the certificate and enroll the replacement before retrying.',
    );
    expect(() => checkClientCertificateTime(certificate(now + day, now + 2 * day))).toThrow(
      "The client certificate is not yet valid. Check this computer's clock and the certificate start time.",
    );
  });

  it.each([
    ['CERT_HAS_EXPIRED', 'The Node certificate or its issuing certificate has expired.'],
    ['CERT_NOT_YET_VALID', "Check this computer's clock and the certificate start time."],
    ['ERR_SSL_SSLV3_ALERT_CERTIFICATE_EXPIRED', 'The Node rejected an expired client certificate chain.'],
    ['ERR_SSL_TLSV1_ALERT_CERTIFICATE_EXPIRED', 'Renew the credentials and check the enrollment.'],
  ])('explains the TLS error %s', (code, text) => {
    const error = Object.assign(new Error(code), { code });
    const problem = peerCertificateTimeProblem(error);
    expect(problem?.message).toContain(text);
    expect(problem?.cause).toBe(error);
  });

  it('leaves other TLS errors to the caller', () => {
    expect(peerCertificateTimeProblem(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))).toBeUndefined();
  });
});
