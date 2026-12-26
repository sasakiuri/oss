// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

function openssl(dir, ...args) {
  execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
}

export function certificates(dir) {
  openssl(
    dir,
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-days',
    '1',
    '-subj',
    '/CN=Test authority',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
  );
  for (const role of ['server', 'client']) issueCertificate(dir, role, role);
}

export function issueCertificate(dir, name, role) {
  openssl(
    dir,
    'req',
    '-new',
    '-newkey',
    'rsa:2048',
    '-nodes',
    '-keyout',
    name + '.key',
    '-out',
    name + '.csr',
    '-subj',
    '/CN=' + name,
  );
  writeFileSync(
    join(dir, 'ext'),
    'basicConstraints=CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=' + role + 'Auth\n',
  );
  openssl(
    dir,
    'x509',
    '-req',
    '-in',
    name + '.csr',
    '-CA',
    'ca.pem',
    '-CAkey',
    'ca.key',
    '-CAcreateserial',
    '-days',
    '1',
    '-out',
    name + '.pem',
    '-extfile',
    'ext',
  );
}
