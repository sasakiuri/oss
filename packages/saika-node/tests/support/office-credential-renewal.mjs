// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID, X509Certificate } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { enroll } from '../../src/enrollment.mjs';

export function renewalCertificates(dir) {
  const file = (name) => join(dir, name);
  const openssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  // An isolated CA can issue certificates with exact validity periods without moving the host clock.
  mkdirSync(file('issued'));
  writeFileSync(file('index.txt'), '');
  writeFileSync(file('serial'), '100000\n');
  writeFileSync(
    file('renewal.cnf'),
    [
      '[ca]',
      'default_ca = local',
      '[local]',
      'database = index.txt',
      'serial = serial',
      'new_certs_dir = issued',
      'certificate = ca.pem',
      'private_key = ca.key',
      'default_md = sha256',
      'policy = subject',
      'unique_subject = no',
      '[subject]',
      'commonName = supplied',
      '[server]',
      'basicConstraints = CA:FALSE',
      'extendedKeyUsage = serverAuth',
      'subjectAltName = IP:127.0.0.1',
      '[client]',
      'basicConstraints = CA:FALSE',
      'extendedKeyUsage = clientAuth',
    ].join('\n'),
  );
  return function issue(role, filename, expired) {
    openssl(
      'ca',
      '-batch',
      '-notext',
      '-config',
      'renewal.cnf',
      '-extensions',
      role,
      '-in',
      role + '.csr',
      ...(expired ? ['-startdate', '200101000000Z', '-enddate', '200102000000Z'] : ['-days', '1']),
      '-out',
      filename,
    );
  };
}

export async function renewDuringUpload({ dir, server, submit, config, grants, checkSaved }) {
  const file = (name) => join(dir, name);
  const read = (name) => readFileSync(file(name));
  const json = (name, value) => writeFileSync(file(name), JSON.stringify(value));
  const issue = renewalCertificates(dir);
  function installServer(filename) {
    server.setSecureContext({ ca: read('ca.pem'), key: read('server.key'), cert: read(filename) });
  }

  const onRequest = () => {
    requests++;
  };
  let requests = 0;
  server.on('request', onRequest);
  issue('server', 'expired-server.pem', true);
  assert.ok(Date.parse(new X509Certificate(read('expired-server.pem')).validTo) < Date.now());
  installServer('expired-server.pem');
  await assert.rejects(submit(), /Node certificate.*expired.*renew/i);
  assert.equal(requests, 0);
  checkSaved();
  issue('server', 'renewed-server.pem', false);
  installServer('renewed-server.pem');

  issue('client', 'expired-client.pem', true);
  const setClient = (name) => {
    for (const { permission } of grants) {
      const profile = permission + '.json';
      json(profile, { ...JSON.parse(read(profile)), certificateFile: name });
    }
  };
  setClient('expired-client.pem');
  await assert.rejects(submit(), /client certificate.*expired.*renew/i);
  assert.equal(requests, 0);
  checkSaved();
  server.off('request', onRequest);

  issue('client', 'renewed-client.pem', false);
  setClient('renewed-client.pem');
  await assert.rejects(submit(), /HTTP 403.*check.*enrollment/i);
  checkSaved();
  const replacement = new X509Certificate(read('renewed-client.pem'));
  json('renewal-node.json', { ...config, ca: 'ca.pem' });
  for (const grant of grants) {
    const { principalId, permission, workspaceId, meetId, personId } = grant;
    const basis = { workspaceId, meetId, operatorId: randomUUID(), authorizationRef: 'Office renewal test' };
    const request = 'renewal-' + permission + '.json';
    const options = { config: file('renewal-node.json'), request: file(request) };
    json(request, { ...basis, tokenSha256: grant.tokenSha256 });
    assert.equal(enroll('revoke', options), 'revoked');
    const grantId = randomUUID();
    json(request, {
      ...basis,
      grantId,
      principalId,
      permission,
      personId,
      validFrom: new Date().toISOString(),
      validUntil: new Date(Date.now() + 600000).toISOString(),
      certificateFingerprint256: replacement.fingerprint256,
    });
    const tokenFile = permission + '-renewed.token';
    assert.equal(
      enroll('issue', { ...options, certificate: file('renewed-client.pem'), tokenFile: file(tokenFile) }),
      'issued',
    );
    const profile = permission + '.json';
    json(profile, { ...JSON.parse(read(profile)), bearerTokenFile: tokenFile });
    const active = JSON.parse(read('grants.json')).find((entry) => entry.grantId === grantId);
    Object.assign(grant, active);
  }
  checkSaved();
}
