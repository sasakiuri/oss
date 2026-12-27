// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, sign, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { stageOfficeUpdate } from '../src/office-update.mjs';

import { testDirectory } from './support/work-dir.mjs';

test('only an update with a valid signature from the pinned office signer reaches the new staging directory', async (t) => {
  const root = testDirectory(t, 'office-signing');
  const file = (n) => join(root, n),
    sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
  function signer(name, usage) {
    execFileSync(
      'openssl',
      [
        'req',
        '-new',
        '-x509',
        '-newkey',
        'ec',
        '-pkeyopt',
        'ec_paramgen_curve:P-256',
        '-nodes',
        '-days',
        '1',
        '-subj',
        '/CN=' + name,
        '-addext',
        'basicConstraints=critical,CA:FALSE',
        '-addext',
        'extendedKeyUsage=' + usage,
        '-keyout',
        file(name + '.key'),
        '-out',
        file(name + '.pem'),
      ],
      { stdio: 'pipe' },
    );
    return {
      certificate: name + '.pem',
      certificateSha256: sha(new X509Certificate(readFileSync(file(name + '.pem'))).raw),
    };
  }
  const good = signer('release', 'codeSigning'),
    other = signer('outside', 'codeSigning'),
    unrelated = signer('tls', 'serverAuth');
  const bytes = Buffer.from('software candidate'),
    config = file('node.json'),
    archive = file('candidate.tgz'),
    signature = file('candidate.sig'),
    output = file('staged');
  const configure = (policy) => writeFileSync(config, JSON.stringify(policy ? { officeUpdateSigner: policy } : {}));
  const signed = (key, data = bytes) =>
    writeFileSync(signature, sign('sha256', data, readFileSync(file(key + '.key'))));
  const stage = (changes = {}) =>
    stageOfficeUpdate({ config, archive, signature, sha256: sha(bytes), output, ...changes });
  writeFileSync(archive, bytes);
  signed('release');
  configure(null);
  await assert.rejects(stage(), /signer/i);
  writeFileSync(config, '{"officeUpdateSigner":null,"officeUpdateSign\\u0065r":' + JSON.stringify(good) + '}');
  await assert.rejects(stage(), /unique property names/);
  assert.equal(existsSync(output), false);
  configure({ ...good, certificate: other.certificate });
  await assert.rejects(stage(), /fingerprint/i);
  configure(unrelated);
  signed('tls');
  await assert.rejects(stage(), /code signing/i);
  configure(good);
  signed('outside');
  await assert.rejects(stage(), /signature/i);
  signed('release');
  await assert.rejects(stage({ sha256: '0'.repeat(64) }), /archive digest/i);
  const approved = new X509Certificate(readFileSync(file(good.certificate)));
  t.mock.timers.enable({ apis: ['Date'], now: approved.validFromDate.getTime() - 1 });
  await assert.rejects(stage(), /validity period/);
  t.mock.timers.setTime(approved.validToDate.getTime());
  await assert.rejects(stage(), /validity period/);
  t.mock.timers.reset();
  assert.equal(existsSync(output), false);
  const result = await stage();
  assert.equal(result.state, 'SIGNATURE_VERIFIED');
  assert.equal(result.certificateSha256, good.certificateSha256);
  assert.deepEqual(readFileSync(join(output, 'update', 'office.tgz')), bytes);
  await assert.rejects(stage(), { code: 'EEXIST' });
  assert.deepEqual(readFileSync(join(output, 'update', 'office.tgz')), bytes);
});
