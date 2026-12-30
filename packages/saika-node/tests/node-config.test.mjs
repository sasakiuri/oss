// SPDX-License-Identifier: Apache-2.0
// @ts-check
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync, truncateSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';

import { readNodeConfig } from '../src/app/node-config.mjs';

import { certificates } from './support/certificates.mjs';
import { testDirectory } from './support/work-dir.mjs';

function office(t) {
  const dir = testDirectory(t, 'config');
  certificates(dir);
  const file = join(dir, 'node.json');
  const base = {
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    profileId: randomUUID(),
    mode: 'ACTIVE',
    host: '127.0.0.1',
    port: 0,
    blobQuotaBytes: 4096,
    uploadLifetimeMs: 600000,
    ca: 'ca.pem',
    key: 'server.key',
    cert: 'server.pem',
    database: 'ledger.sqlite',
    grants: 'grants.json',
  };
  /** @param {object} [changes] */
  const read = (changes = {}) => {
    writeFileSync(file, JSON.stringify({ ...base, ...changes }));
    return readNodeConfig(file);
  };
  return { dir, file, base, read };
}

test('the service refuses oversized TLS material before starting a listener', (t) => {
  const { dir, read } = office(t);
  const filename = join(dir, 'large.pem');
  writeFileSync(filename, 'test-only');
  truncateSync(filename, 1024 * 1024 + 1);
  for (const field of ['cert', 'key', 'ca']) assert.throws(() => read({ [field]: 'large.pem' }), /size limit/);
});

test('a service configuration resolves its local files and reads the TLS material', (t) => {
  const { dir, read } = office(t);
  const startup = read({
    authorityApprovals: 'approvals.json',
    meetCloseout: { archiveDirectory: 'archive', statementFile: 'statement.json', custodianPublicKeyFile: 'k.pem' },
  });
  assert.ok('tls' in startup);
  const { config, tls } = startup;
  assert.ok(Object.isFrozen(config));
  assert.equal(config.database, join(dir, 'ledger.sqlite'));
  assert.equal(config.grants, join(dir, 'grants.json'));
  assert.equal(config.authorityApprovals, join(dir, 'approvals.json'));
  assert.deepEqual(config.meetCloseout, {
    archiveDirectory: join(dir, 'archive'),
    statementFile: join(dir, 'statement.json'),
    custodianPublicKeyFile: join(dir, 'k.pem'),
    originalFiles: [],
  });
  assert.deepEqual(tls.cert, readFileSync(join(dir, 'server.pem')));
  assert.deepEqual(tls.key, readFileSync(join(dir, 'server.key')));
  assert.deepEqual(tls.ca, readFileSync(join(dir, 'ca.pem')));
  // Read-only modes leave the meet closeout files unresolved; they are not used there.
  const closeout = { archiveDirectory: 'archive', statementFile: 's.json', custodianPublicKeyFile: 'k.pem' };
  assert.deepEqual(read({ mode: 'REPLAY', meetCloseout: closeout }).config.meetCloseout, closeout);
});

test('a personal profile is returned as read for its own checks', (t) => {
  const { read } = office(t);
  const startup = read({ profile: 'solo', workspaceId: 'not checked here' });
  const { config } = startup;
  assert.equal(config.workspaceId, 'not checked here');
  assert.equal('tls' in startup, false);
});

test('access settings reject ambiguous JSON without echoing its contents', (t) => {
  const file = join(testDirectory(t, 'config'), 'local.json');
  for (const bytes of [
    '{"profile":"service","profile":"solo"}',
    '{"profile":"solo","list":[{"name":"private","\\u006eame":"two"}]}',
    '{"profile":"solo","name":"\\ud800"}',
    '{"profile":"solo","key": private-data}',
    Buffer.concat([Buffer.from('{"profile":"solo","name":"'), Buffer.from([0xff]), Buffer.from('"}')]),
  ]) {
    writeFileSync(file, bytes);
    assert.throws(() => readNodeConfig(file), {
      name: 'SyntaxError',
      message: 'Access files require valid UTF-8 JSON with unique property names.',
    });
  }
  const config = { profile: 'solo', list: [{ 'a:b': '"string":\\' }, { 'a:b': '名前:資料' }] };
  writeFileSync(file, JSON.stringify(config));
  assert.deepEqual(readNodeConfig(file).config, config);
});

test('a service configuration is refused with the reason an operator can act on', (t) => {
  const { dir, file, read } = office(t);
  assert.throws(
    () => readNodeConfig(join(dir, 'missing.json')),
    /Configuration file is missing: .*archive\.mjs create/s,
  );
  writeFileSync(file, '{');
  assert.throws(() => readNodeConfig(file), SyntaxError);
  for (const [changes, message] of [
    [{ plugins: ['paper-index'] }, /External plugins are disabled/],
    [{ plugins: [], profile: 'solo', workspaceId: 'x' }, null],
    [{ profileId: 'x' }, /Invalid Id/],
    [{ nodeId: randomUUID() }, /Invalid Id/],
    [{ mode: 'PASSIVE' }, /Invalid mode/],
    [{ port: 65536 }, /Specify a listening host and port/],
    [{ host: '' }, /Specify a listening host and port/],
    [{ blobQuotaBytes: 0 }, /Specify a positive storage quota and a valid upload lifetime/],
    [{ uploadLifetimeMs: 1e16 }, /Specify a positive storage quota and a valid upload lifetime/],
    [{ cert: 'missing.pem' }, /TLS certificate is unavailable[\s\S]*archive\.mjs create/],
    [{ database: '' }, /Missing database/],
    [{ grants: undefined }, /Missing grants/],
    [{ meetCloseout: { archiveDirectory: ' ' } }, /Specify the local meet closeout files/],
    [{ directorPublicationSource: { meetId: randomUUID() } }, /Register the Director publication source/],
  ]) {
    if (message === null) assert.doesNotThrow(() => read(changes));
    else assert.throws(() => read(changes), message, JSON.stringify(changes));
  }
});

test('service checks and credential diagnostics keep the first failing field', (t) => {
  const { read } = office(t);
  const missing = { cert: 'absent.pem', key: 'absent.key', ca: 'absent-ca.pem', database: '' };
  assert.throws(() => read({ ...missing, uploadLifetimeMs: 0 }), /Specify a positive storage quota/);
  assert.throws(() => read({ ...missing, uploadLifetimeMs: Number.MAX_SAFE_INTEGER }), /valid upload lifetime/);
  assert.throws(() => read(missing), { code: 'ENOENT', message: /^TLS certificate is unavailable/ });
  assert.throws(() => read({ ...missing, cert: 'server.pem' }), {
    code: 'ENOENT',
    message: /^TLS private key is unavailable/,
  });
  assert.throws(() => read({ ca: missing.ca, database: '' }), {
    code: 'ENOENT',
    message: /^TLS CA certificate is unavailable/,
  });
  assert.throws(() => read({ key: '' }), /Missing key/);
  assert.throws(() => read({ ca: undefined }), /Missing ca/);
  assert.throws(() => read({ profile: 'solo', plugins: ['enabled'] }), /External plugins are disabled/);
});

test('only active settings resolve closeout originals and a registered Director publication database', (t) => {
  const { base, dir, read } = office(t);
  const meetCloseout = {
    archiveDirectory: 'archive',
    statementFile: 'state.json',
    custodianPublicKeyFile: 'custodian.pem',
    originalFiles: ['source/one', join(dir, 'two'), 'source/one'],
  };
  const directorPublicationSource = {
    database: 'source/results.sqlite',
    fileIdentity: '3:100:201',
    meetId: base.meetId,
  };
  const { config } = read({ meetCloseout, directorPublicationSource });
  assert.ok('directorPublicationSource' in config);
  assert.deepEqual(config.meetCloseout, {
    archiveDirectory: join(dir, 'archive'),
    statementFile: join(dir, 'state.json'),
    custodianPublicKeyFile: join(dir, 'custodian.pem'),
    originalFiles: [join(dir, 'source/one'), join(dir, 'two'), join(dir, 'source/one')],
  });
  assert.deepEqual(config.directorPublicationSource, {
    database: join(dir, 'source/results.sqlite'),
    fileIdentity: directorPublicationSource.fileIdentity,
  });
  const invalidSource = { ...directorPublicationSource, fileIdentity: '3:100' };
  assert.throws(() => read({ directorPublicationSource: invalidSource }), /Register the Director/);
  assert.throws(
    () => read({ meetCloseout: { ...meetCloseout, originalFiles: [' '] }, directorPublicationSource: invalidSource }),
    /Specify the local meet closeout files/,
  );
  const optional = {
    meetCloseout,
    directorPublicationSource: invalidSource,
    venueSync: 'missing.json',
    venueRecordExchange: {},
  };
  for (const mode of ['RECOVERY', 'REPLAY']) {
    const startup = read({ mode, ...optional });
    for (const [name, value] of Object.entries(optional)) assert.deepEqual(startup.config[name], value);
    assert.equal('venueRecordKeys' in startup.config, false);
  }
});
