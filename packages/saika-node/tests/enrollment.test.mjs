// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { existsSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { delimiter, isAbsolute, join, relative } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import { identify } from '../src/app/auth.mjs';
import { enroll } from '../src/enrollment.mjs';

import { testDirectory } from './support/work-dir.mjs';

const invoke = promisify(execFile);
const cli = fileURLToPath(new URL('../src/enrollment.mjs', import.meta.url));

test('operator-verified enrollment and revocation', async (t) => {
  const dir = testDirectory(t, 'enrollment');
  const file = (name) => join(dir, name);
  const json = (name, value) => writeFileSync(file(name), JSON.stringify(value), { mode: 0o600 });
  const ledger = () => JSON.parse(readFileSync(file('grants.json'), 'utf8'));
  const openssl = (...args) => execFileSync('openssl', args, { cwd: dir, stdio: 'pipe' });
  openssl(
    'req',
    '-new',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    'ca.key',
    '-out',
    'ca.pem',
    '-days',
    '10',
    '-subj',
    '/CN=Test CA',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
  );
  openssl(
    'req',
    '-new',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:prime256v1',
    '-nodes',
    '-keyout',
    'client.key',
    '-out',
    'client.csr',
    '-subj',
    '/CN=Local test',
  );
  function sign(cert, purpose, days = '9') {
    writeFileSync(
      file('extensions'),
      'basicConstraints=critical,CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=' + purpose + '\n',
    );
    openssl(
      'x509',
      '-req',
      '-in',
      'client.csr',
      '-CA',
      'ca.pem',
      '-CAkey',
      'ca.key',
      '-CAcreateserial',
      '-extfile',
      'extensions',
      '-days',
      days,
      '-out',
      cert,
    );
  }
  sign('client.pem', 'clientAuth');
  sign('server.pem', 'serverAuth');
  const certificate = new X509Certificate(readFileSync(file('client.pem')));
  const workspaceId = randomUUID(),
    meetId = randomUUID();
  const config = { workspaceId, meetId, ca: 'ca.pem', grants: 'grants.json' };
  json('node.json', config);
  json('grants.json', []);
  const request = {
    workspaceId,
    meetId,
    grantId: randomUUID(),
    operatorId: randomUUID(),
    principalId: randomUUID(),
    personId: randomUUID(),
    authorizationRef: 'local ledger 1',
    permission: 'case-clerk',
    certificateFingerprint256: certificate.fingerprint256,
    validFrom: new Date().toISOString(),
    validUntil: new Date(Date.now() + 3600_000).toISOString(),
  };
  const opts = {
    config: file('node.json'),
    request: file('issue.json'),
    certificate: file('client.pem'),
    tokenFile: file('clerk.token'),
  };
  await t.test('does not verify a grant through an OpenSSL program relative to the working directory', (t) => {
    const original = process.env.PATH;
    const executable = process.platform === 'win32' ? 'openssl.exe' : 'openssl';
    const directory = original?.split(delimiter).find((dir) => isAbsolute(dir) && existsSync(join(dir, executable)));
    if (!directory || isAbsolute(relative(process.cwd(), directory))) return t.skip('No same-volume OpenSSL directory');
    const local = {
      config: file('relative-node.json'),
      request: file('relative-request.json'),
      certificate: opts.certificate,
      tokenFile: file('relative.token'),
    };
    json('relative-node.json', { ...config, grants: 'relative-grants.json' });
    json('relative-grants.json', []);
    json('relative-request.json', request);
    try {
      process.env.PATH = relative(process.cwd(), directory) || '.';
      assert.throws(() => enroll('issue', local), /OpenSSL is required/);
    } finally {
      process.env.PATH = original;
    }
    assert.equal(existsSync(local.tokenFile), false);
    assert.deepEqual(JSON.parse(readFileSync(file('relative-grants.json'), 'utf8')), []);
  });
  await t.test('refuses duplicate request fields before issuing a credential or changing the registry', () => {
    const ambiguous = '{"permission":"publication-reader",' + JSON.stringify(request).slice(1);
    writeFileSync(file('ambiguous.json'), ambiguous);
    assert.throws(() => enroll('issue', { ...opts, request: file('ambiguous.json') }), /unique property names/);
    assert.equal(existsSync(opts.tokenFile), false);
    assert.deepEqual(ledger(), []);
  });
  await t.test('checks the enrollment and both office TLS chains through the planned end plus 24 hours', async () => {
    const until = Date.now() + 3 * 86400000;
    const plannedEnd = new Date(until - 86400000).toISOString();
    const issue = { ...request, grantId: randomUUID(), validUntil: new Date(until).toISOString() };
    const localConfig = { ...config, grants: 'window-grants.json', cert: 'server.pem' };
    json('window-config.json', localConfig);
    json('window-grants.json', []);
    json('window-request.json', issue);
    const windowOpts = { config: file('window-config.json'), request: file('window-request.json') };
    const localCertificate = file('client.pem');
    const args = [
      cli,
      'check-window',
      '--config',
      windowOpts.config,
      '--request',
      windowOpts.request,
      '--certificate',
      localCertificate,
      '--planned-end',
      plannedEnd,
    ];
    const inspect = (end = plannedEnd, cert = localCertificate) =>
      enroll('check-window', { ...windowOpts, plannedEnd: end, certificate: cert });
    assert.deepEqual(inspect().issues, ['GRANT_NOT_ISSUED']);
    assert.throws(() => inspect('9999-12-31T00:00:00Z'), /UTC year/);
    enroll('issue', { ...windowOpts, certificate: localCertificate, tokenFile: file('window.token') });
    const saved = readFileSync(file('window-grants.json'));
    const report = JSON.parse((await invoke(process.execPath, args)).stdout);
    assert.equal(report.requiredUntil, issue.validUntil);
    assert.equal(report.state, 'ACTIVE');
    assert.deepEqual(report.issues, []);
    assert.equal(report.coversWindow, true);
    const extended = inspect(plannedEnd.replace('Z', '1Z'));
    assert.equal(extended.requiredUntil, issue.validUntil.replace('Z', '1Z'));
    assert.deepEqual(extended.issues, ['GRANT_ENDS_EARLY']);
    const clockSource = 'Reading from the registration office reference clock';
    const observed = (earliest, latest) =>
      json('window-request.json', {
        ...issue,
        clockReference: { source: clockSource, earliest, latest },
      });
    const offset = (ms) => new Date(Date.now() + ms).toISOString();
    observed(offset(-60000), offset(60000));
    const aligned = inspect();
    assert.equal(aligned.clockComparison.source, clockSource);
    assert.equal(aligned.clockComparison.state, 'WITHIN_REFERENCE_WINDOW');
    assert.equal(aligned.coversWindow, true);
    for (const delta of [-86400000, 86400000]) {
      observed(offset(delta - 60000), offset(delta + 60000));
      const mismatch = inspect();
      assert.deepEqual(mismatch.issues, ['LOCAL_CLOCK_OUTSIDE_REFERENCE_WINDOW']);
      assert.equal(mismatch.coversWindow, false);
      assert.equal(mismatch.clockComparison.state, 'OUTSIDE_REFERENCE_WINDOW');
      assert.equal(mismatch.clockComparison.checkedAt.endsWith('Z'), true);
    }
    observed(offset(2000), offset(-2000));
    assert.throws(() => inspect(), /clock reference/i);
    json('window-request.json', issue);
    assert.deepEqual(inspect(new Date(Date.parse(plannedEnd) + 1).toISOString()).issues, ['GRANT_ENDS_EARLY']);
    assert.ok(inspect(plannedEnd, file('server.pem')).issues.includes('CLIENT_CERTIFICATE_MISMATCH'));
    sign('short-server.pem', 'serverAuth', '1');
    json('window-config.json', { ...localConfig, cert: 'short-server.pem' });
    const short = inspect();
    assert.equal(short.coversWindow, false);
    assert.deepEqual(short.issues, ['SERVER_CERTIFICATE_WINDOW']);
    await assert.rejects(
      invoke(process.execPath, args),
      (error) => error.code === 2 && JSON.parse(error.stdout).coversWindow === false,
    );
    json('window-config.json', { ...localConfig, ca: 'server.pem' });
    assert.deepEqual(inspect().issues, ['CLIENT_CERTIFICATE_WINDOW', 'SERVER_CERTIFICATE_WINDOW']);
    json('window-config.json', localConfig);
    assert.throws(() => inspect('invalid'));
    assert.throws(() => inspect(new Date(Date.now() - 1000).toISOString()), /future/);
    assert.deepEqual(readFileSync(file('window-grants.json')), saved);
    assert.equal(enroll('revoke', windowOpts), 'revoked');
    assert.deepEqual(inspect().issues, ['GRANT_REVOKED']);
  });
  const revoke = {
    workspaceId,
    meetId,
    operatorId: randomUUID(),
    authorizationRef: 'local ledger 2',
    grantId: request.grantId,
  };
  const revokeOpts = { config: opts.config, request: file('revoke.json') };
  json('issue.json', request);
  json('revoke.json', revoke);
  await t.test('bad fingerprints, certificate purposes or chains, scope and validity create no bearer', () => {
    for (const fields of [
      { certificateFingerprint256: new X509Certificate(readFileSync(file('ca.pem'))).fingerprint256 },
      { permission: 'administrator' },
      { personId: 'invalid' },
      {
        permission: 'procedure-official',
        personId: randomUUID(),
        caseIds: [randomUUID()],
        referralOwner: { nodeId: randomUUID(), epoch: randomUUID() },
      },
      { meetId: randomUUID() },
      { validUntil: new Date(Date.now() + 8 * 86400_000).toISOString() },
      { validUntil: new Date(Date.parse(request.validFrom) + 7 * 86400_000).toISOString().replace('Z', '1Z') },
      { validUntil: request.validFrom },
      { authorizationRef: ' ' },
    ]) {
      json('issue.json', { ...request, ...fields });
      assert.throws(() => enroll('issue', opts));
    }
    json('issue.json', {
      ...request,
      certificateFingerprint256: new X509Certificate(readFileSync(file('server.pem'))).fingerprint256,
    });
    assert.throws(() => enroll('issue', { ...opts, certificate: file('server.pem') }), /chain, purpose or time/);
    json('issue.json', request);
    json('node.json', { ...config, ca: 'server.pem' });
    assert.throws(() => enroll('issue', opts), /chain, purpose or time/);
    json('node.json', config);
    assert.equal(existsSync(opts.tokenFile), false);
    assert.deepEqual(ledger(), []);
  });
  await t.test(
    'a new private credential works with the server and cannot be overwritten or replayed after revocation',
    async () => {
      writeFileSync(file('occupied.token'), 'keep');
      assert.throws(() => enroll('issue', { ...opts, tokenFile: file('occupied.token') }));
      assert.equal(readFileSync(file('occupied.token'), 'utf8'), 'keep');
      assert.deepEqual(ledger(), []);
      const output = await invoke(process.execPath, [
        cli,
        'issue',
        '--config',
        opts.config,
        '--request',
        opts.request,
        '--certificate',
        opts.certificate,
        '--token-file',
        opts.tokenFile,
      ]);
      const secret = readFileSync(opts.tokenFile, 'utf8').trim();
      assert.equal(output.stdout.trim(), 'issued');
      assert.equal(output.stderr.includes(secret), false);
      if (process.platform !== 'win32') assert.equal(statSync(opts.tokenFile).mode & 0o777, 0o600);
      const row = ledger()[0];
      assert.equal(row.tokenSha256, createHash('sha256').update(secret).digest('hex'));
      assert.equal(JSON.stringify(row).includes(secret), false);
      assert.equal(row.operatorId, request.operatorId);
      assert.equal(row.personId, request.personId);
      const verify = () =>
        identify(
          {
            headers: { authorization: 'Bearer ' + secret },
            socket: { authorized: true, getPeerX509Certificate: () => certificate },
          },
          { ...config, grants: file('grants.json') },
        );
      assert.equal(verify().principalId, request.principalId);
      assert.equal(verify().personId, request.personId);
      assert.equal(enroll('issue', opts), 'already-issued');
      const { personId: _personId, ...withoutPerson } = request;
      json('issue.json', withoutPerson);
      assert.throws(() => enroll('issue', opts), /different terms/);
      json('issue.json', request);
      const saved = readFileSync(opts.tokenFile);
      const missing = file('unavailable.token');
      assert.throws(() => enroll('issue', { ...opts, tokenFile: missing }), /token file does not match/);
      assert.equal(existsSync(missing), false);
      const different = file('other.token');
      const otherContents = 'different-owner-token-0123456789000000000000000000\n';
      writeFileSync(different, otherContents, { mode: 0o600 });
      assert.throws(() => enroll('issue', { ...opts, tokenFile: different }), /token file does not match/);
      assert.deepEqual(readFileSync(opts.tokenFile), saved);
      assert.equal(readFileSync(different, 'utf8'), otherContents);
      assert.deepEqual(ledger(), [row]);
      const parallel = await Promise.allSettled([
        invoke(process.execPath, [
          cli,
          'issue',
          '--config',
          opts.config,
          '--request',
          opts.request,
          '--certificate',
          opts.certificate,
          '--token-file',
          opts.tokenFile,
        ]),
        invoke(process.execPath, [cli, 'revoke', '--config', opts.config, '--request', revokeOpts.request]),
      ]);
      assert.equal(parallel[1].status, 'fulfilled');
      assert.throws(verify, { code: 'ACCESS_DENIED' });
      assert.equal(enroll('revoke', revokeOpts), 'already-revoked');
      assert.throws(() => enroll('issue', { ...opts, tokenFile: file('replay.token') }), /already been used/);
      assert.equal(existsSync(file('replay.token')), false);
      assert.equal(ledger()[0].revokedBy, revoke.operatorId);
      assert.equal(ledger()[0].revocationAuthorizationRef, revoke.authorizationRef);
    },
  );
  await t.test('reconciles interrupted issuance by grant ID across the durable authorization boundary', async () => {
    const req = { ...request, grantId: randomUUID() };
    json('recover-node.json', { ...config, grants: 'recover-grants.json' });
    json('recover-grants.json', []);
    json('recover-request.json', req);
    const options = { config: file('recover-node.json'), request: file('recover-request.json') };
    const baseArgs = ['--config', options.config, '--request', options.request];
    const issueArgs = (token) => [
      cli,
      'issue',
      ...baseArgs,
      '--certificate',
      opts.certificate,
      '--token-file',
      file(token),
    ];
    const status = async () => JSON.parse((await invoke(process.execPath, [cli, 'status', ...baseArgs])).stdout);
    const crashProbe = file('stop-on-publish.cjs');
    writeFileSync(
      crashProbe,
      `
      const fs = require('node:fs');
      const rename = fs.renameSync;
      fs.renameSync = function (src, dest) {
        if (dest === process.env.TEST_ENROLLMENT_LEDGER) {
          if (process.env.TEST_ENROLLMENT_PHASE === 'after') rename(src, dest);
          process.exit(86);
        }
        return rename(src, dest);
      };
      require('node:module').syncBuiltinESMExports();
    `,
    );
    const stop = (phase, token) =>
      assert.rejects(
        invoke(process.execPath, ['--require', crashProbe, ...issueArgs(token)], {
          env: { ...process.env, TEST_ENROLLMENT_LEDGER: file('recover-grants.json'), TEST_ENROLLMENT_PHASE: phase },
        }),
        { code: 86 },
      );
    await stop('before', 'interrupted.token');
    assert.ok(existsSync(file('interrupted.token')));
    const initial = await status();
    assert.deepEqual(initial, { grantId: req.grantId, workspaceId, meetId, state: 'NOT_ISSUED' });
    const authenticate = (token) =>
      identify(
        {
          headers: { authorization: 'Bearer ' + readFileSync(file(token), 'utf8').trim() },
          socket: { authorized: true, getPeerX509Certificate: () => certificate },
        },
        { ...config, grants: file('recover-grants.json') },
      );
    assert.throws(() => authenticate('interrupted.token'), { code: 'ACCESS_DENIED' });
    await stop('after', 'replacement.token');
    const active = await status();
    assert.deepEqual(active, {
      ...initial,
      state: 'ACTIVE',
      principalId: req.principalId,
      permission: req.permission,
      validFrom: req.validFrom,
      validUntil: req.validUntil,
    });
    assert.equal(authenticate('replacement.token').principalId, req.principalId);
    assert.throws(() => authenticate('interrupted.token'), { code: 'ACCESS_DENIED' });
    assert.equal((await invoke(process.execPath, issueArgs('replacement.token'))).stdout.trim(), 'already-issued');
    assert.equal(JSON.parse(readFileSync(file('recover-grants.json'))).length, 1);
    const savedLedger = JSON.parse(readFileSync(file('recover-grants.json')));
    const earlier = (offset) => new Date(Date.now() + offset).toISOString();
    for (const [state, from, until] of [
      ['SCHEDULED', 3600000, 7200000],
      ['EXPIRED', -7200000, -3600000],
    ]) {
      const timed = { ...savedLedger[0], validFrom: earlier(from), validUntil: earlier(until) };
      json('time-grants.json', [timed]);
      json('time-node.json', { ...config, grants: 'time-grants.json' });
      assert.deepEqual(enroll('status', { ...options, config: file('time-node.json') }), {
        ...active,
        state,
        validFrom: timed.validFrom,
        validUntil: timed.validUntil,
      });
    }
    const revocation = {
      grantId: req.grantId,
      operatorId: req.operatorId,
      authorizationRef: req.authorizationRef,
      workspaceId,
      meetId,
    };
    json('recover-revoke.json', revocation);
    assert.equal(enroll('revoke', { ...options, request: file('recover-revoke.json') }), 'revoked');
    assert.deepEqual(await status(), { ...active, state: 'REVOKED' });
    await assert.rejects(invoke(process.execPath, issueArgs('revoked-retry.token')));
    assert.equal(existsSync(file('revoked-retry.token')), false);
    assert.throws(() => authenticate('replacement.token'), { code: 'ACCESS_DENIED' });
    json('recover-request.json', { ...req, meetId: randomUUID() });
    await assert.rejects(status(), /scope differs/);
  });
  await t.test('issuing and renewing a meeting recorder binds the named appointment and generation', () => {
    json('meeting-node.json', { ...config, grants: 'meeting-grants.json' });
    json('meeting-grants.json', []);
    const recorder = {
      ...request,
      permission: 'meeting-recorder',
      appointmentId: randomUUID(),
      appointmentGeneration: '2',
    };
    const options = {
      ...opts,
      config: file('meeting-node.json'),
      request: file('meeting.json'),
      tokenFile: file('meeting.token'),
    };
    json('meeting.json', recorder);
    assert.equal(enroll('issue', options), 'issued');
    assert.equal(enroll('issue', options), 'already-issued');
    const [issued] = JSON.parse(readFileSync(file('meeting-grants.json')));
    for (const key of ['personId', 'appointmentId', 'appointmentGeneration']) {
      assert.equal(issued[key], recorder[key]);
      json('meeting.json', { ...recorder, [key]: key === 'appointmentGeneration' ? '3' : randomUUID() });
      assert.throws(() => enroll('issue', options), /different terms/);
      json('meeting.json', { ...recorder, grantId: randomUUID(), [key]: undefined });
      assert.throws(() => enroll('issue', { ...options, tokenFile: file('invalid-recorder.token') }));
      assert.equal(existsSync(file('invalid-recorder.token')), false);
    }
  });
  await t.test('candidate preparer enrollment pins the result scope and its exact receiving scope', () => {
    json('candidate-node.json', { ...config, grants: 'candidate-grants.json' });
    json('candidate-grants.json', []);
    const assigned = {
      ...request,
      grantId: randomUUID(),
      permission: 'candidate-preparer',
      scopeId: randomUUID(),
      scopeDigest: 'sha256:' + '4'.repeat(64),
    };
    const options = {
      ...opts,
      config: file('candidate-node.json'),
      request: file('candidate.json'),
      tokenFile: file('candidate.token'),
    };
    json('candidate.json', assigned);
    assert.equal(enroll('issue', options), 'issued');
    assert.equal(enroll('issue', options), 'already-issued');
    const [readGrant] = JSON.parse(readFileSync(file('candidate-grants.json'), 'utf8'));
    assert.equal(readGrant.prepareCandidates, undefined);
    assert.equal(readGrant.personId, undefined);
    const writer = { ...assigned, grantId: randomUUID(), prepareCandidates: true, personId: randomUUID() };
    json('candidate.json', writer);
    assert.equal(enroll('issue', { ...options, tokenFile: file('writer-candidate.token') }), 'issued');
    const ledger = file('candidate-grants.json');
    const written = readFileSync(ledger);
    for (const prepareCandidates of [false, undefined]) {
      json('candidate.json', { ...writer, prepareCandidates, personId: undefined });
      assert.throws(
        () => enroll('issue', { ...options, tokenFile: file('writer-candidate.token') }),
        /different terms/,
      );
      assert.deepEqual(readFileSync(ledger), written);
    }
    json('candidate.json', { ...assigned, prepareCandidates: false });
    assert.equal(enroll('issue', options), 'already-issued');
    const reviewer = {
      ...assigned,
      permission: 'result-reviewer',
      grantId: randomUUID(),
      personId: randomUUID(),
      appointmentId: randomUUID(),
      appointmentGeneration: '1',
    };
    const reviewOptions = { ...options, tokenFile: file('reviewer-candidate.token') };
    json('candidate.json', reviewer);
    assert.equal(enroll('issue', reviewOptions), 'issued');
    assert.equal(enroll('issue', reviewOptions), 'already-issued');
    const reviewed = readFileSync(ledger);
    json('candidate.json', { ...reviewer, appointmentId: undefined, appointmentGeneration: undefined });
    assert.throws(() => enroll('issue', reviewOptions), /different terms/);
    assert.deepEqual(readFileSync(ledger), reviewed);
    json('candidate.json', { ...writer, grantId: randomUUID(), prepareCandidates: 'true' });
    assert.throws(() => enroll('issue', { ...options, tokenFile: file('invalid-candidate.token') }));
    for (const [key, value] of [
      ['scopeId', randomUUID()],
      ['scopeDigest', 'sha256:' + '5'.repeat(64)],
    ]) {
      json('candidate.json', { ...assigned, [key]: value });
      assert.throws(() => enroll('issue', options), /different terms/);
      json('candidate.json', { ...assigned, grantId: randomUUID(), [key]: undefined });
      assert.throws(() => enroll('issue', options), /Invalid/);
    }
  });
  for (const permission of ['evidence-custodian', 'cashier'])
    await t.test(permission + ' enrollment binds a person, appointment generation and assigned cases', () => {
      json(permission + '-node.json', { ...config, grants: permission + '-grants.json' });
      json(permission + '-grants.json', []);
      const assigned = [randomUUID(), randomUUID()].sort();
      const holder = {
        ...request,
        permission,
        appointmentId: randomUUID(),
        appointmentGeneration: '1',
        caseIds: assigned.toReversed(),
      };
      const options = {
        ...opts,
        config: file(permission + '-node.json'),
        request: file(permission + '.json'),
        tokenFile: file(permission + '.token'),
      };
      json(permission + '.json', holder);
      assert.equal(enroll('issue', options), 'issued');
      const [issued] = JSON.parse(readFileSync(file(permission + '-grants.json')));
      assert.deepEqual(issued.caseIds, assigned);
      for (const key of ['personId', 'appointmentId', 'appointmentGeneration']) assert.equal(issued[key], holder[key]);
      json(permission + '.json', { ...holder, caseIds: assigned });
      assert.equal(enroll('issue', options), 'already-issued');
      json(permission + '.json', { ...holder, caseIds: [assigned[0]] });
      assert.throws(() => enroll('issue', options), /different terms/);
      json(permission + '.json', { ...holder, grantId: randomUUID(), caseIds: [] });
      assert.throws(() => enroll('issue', { ...options, tokenFile: file('invalid-' + permission + '.token') }));
    });
  for (const field of ['referralOwner', 'manualOutcomeOwner', 'admissibilityOwner', 'stayOwner'])
    await t.test('reissuing an official grant requires the same ' + field + ' and epoch', () => {
      const referralOwner = { nodeId: randomUUID(), epoch: randomUUID() };
      json('official-node.json', {
        ...config,
        nodeId: referralOwner.nodeId,
        ownerEpoch: referralOwner.epoch,
        grants: 'official-grants.json',
      });
      json('official-grants.json', []);
      const official = { ...request, grantId: randomUUID(), permission: 'procedure-official', caseIds: [randomUUID()] };
      const issued = { ...official, [field]: referralOwner };
      const options = {
        ...opts,
        config: file('official-node.json'),
        request: file('official.json'),
        tokenFile: file(field + '.token'),
      };
      json('official.json', issued);
      assert.equal(enroll('issue', options), 'issued');
      assert.equal(enroll('issue', options), 'already-issued');
      const saved = readFileSync(file('official-grants.json'));
      assert.deepEqual(JSON.parse(saved)[0][field], referralOwner);
      json('official.json', official);
      assert.throws(() => enroll('issue', options), {
        message: 'Grant ID has already been used with revoked or different terms',
      });
      assert.deepEqual(readFileSync(file('official-grants.json')), saved);
    });
  await t.test('independent parallel issuances preserve each other and malformed ledgers stay untouched', async () => {
    const terms = ['case-clerk', 'evidence-submitter', 'authority-registrar'].map((permission, i) => ({
      ...request,
      permission,
      grantId: randomUUID(),
      principalId: randomUUID(),
      authorizationRef: 'record ' + i,
    }));
    for (const [i, item] of terms.entries()) json('request' + i + '.json', item);
    await Promise.all(
      terms.map((_, i) =>
        invoke(process.execPath, [
          cli,
          'issue',
          '--config',
          opts.config,
          '--request',
          file('request' + i + '.json'),
          '--certificate',
          opts.certificate,
          '--token-file',
          file('actor' + i + '.token'),
        ]),
      ),
    );
    assert.deepEqual(
      new Set(ledger().map((row) => row.grantId)),
      new Set([request, ...terms].map((row) => row.grantId)),
    );
    const legacy = ledger()[1];
    delete legacy.grantId;
    json('grants.json', [legacy]);
    json('legacy.json', {
      workspaceId,
      meetId,
      operatorId: revoke.operatorId,
      authorizationRef: 'record 3',
      tokenSha256: legacy.tokenSha256,
    });
    assert.equal(enroll('revoke', { ...revokeOpts, request: file('legacy.json') }), 'revoked');
    assert.equal(enroll('revoke', { ...revokeOpts, request: file('legacy.json') }), 'already-revoked');
    json('grants.json', [legacy, legacy]);
    const before = readFileSync(file('grants.json'));
    assert.throws(() => enroll('revoke', { ...revokeOpts, request: file('legacy.json') }), /ambiguous/);
    assert.deepEqual(readFileSync(file('grants.json')), before);
  });
});
