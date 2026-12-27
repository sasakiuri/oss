// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomBytes, randomUUID, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { request } from 'node:https';
import { createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { checkDocuments } from '../../repo-tooling/documents.mjs';
import { requireOfficeRuntime } from '../src/app/office-runtime.mjs';
import { certificates } from '../tests/support/certificates.mjs';

const { values } = parseArgs({
  options: {
    archive: { type: 'string' },
    sha256: { type: 'string' },
    work: { type: 'string' },
    'sqlite-manifest': { type: 'string' },
    'sqlite-sha256': { type: 'string' },
  },
});
if (!values.archive || !values.work || !/^[a-f0-9]{64}$/.test(values.sha256 ?? ''))
  throw new Error('Supply --archive FILE --sha256 DIGEST --work DIRECTORY.');
if (Boolean(values['sqlite-manifest']) !== Boolean(values['sqlite-sha256']))
  throw new Error('Supply --sqlite-manifest and --sqlite-sha256 together.');
requireOfficeRuntime(process.versions.node);
const base = process.env.INIT_CWD ?? process.cwd();
const archive = resolve(base, values.archive),
  parent = resolve(base, values.work);
const hash = createHash('sha256');
for await (const chunk of createReadStream(archive)) hash.update(chunk);
assert.equal(hash.digest('hex'), values.sha256, 'Archive SHA-256 differs');
const tar = (...args) => execFileSync('tar', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
const files = tar('-tzf', archive).trim().split(/\r?\n/);
const unique = new Set();
for (const file of files) {
  assert.ok(
    file.startsWith('package/') &&
      !/[\\:\x00-\x1f]/.test(file) &&
      file.split('/').every((part) => part && !['.', '..', '.local', '.git'].includes(part)),
    'Invalid archive path',
  );
  assert.ok(!unique.has(file.toLowerCase()), 'Duplicate archive path');
  unique.add(file.toLowerCase());
}
assert.ok(
  tar('-tvzf', archive)
    .trim()
    .split(/\r?\n/)
    .every((line) => line.startsWith('-')),
  'Expected only regular files',
);
await mkdir(parent, { recursive: true });
const work = await mkdtemp(join(parent, 'saika-office-verify-'));
const installed = join(work, 'package'),
  state = join(work, 'state');
let child;
async function stop() {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const exited = once(child, 'exit');
  const deadline = setTimeout(() => child.kill('SIGKILL'), 5000);
  try {
    child.kill();
    await exited;
  } finally {
    clearTimeout(deadline);
  }
}
try {
  tar('-xzf', archive, '-C', work);
  assert.deepEqual(
    await readFile(join(installed, 'LICENSE')),
    await readFile(join(installed, 'packages/saika-node/LICENSE')),
    'The distribution license differs from the Saika Node license',
  );
  const manuals = files
    .filter((file) => file.startsWith('package/packages/') && file.endsWith('.md'))
    .map((file) => file.slice('package/'.length));
  assert.ok(manuals.includes('packages/saika-node/README.md'), 'Missing service manual');
  assert.deepEqual(checkDocuments(installed, manuals), [], 'Broken link in a packaged manual');
  const manifest = JSON.parse(await readFile(join(installed, 'distribution.json'), 'utf8'));
  assert.equal(
    process.versions.node,
    manifest.node,
    'Use the same patched Node.js release as the distribution builder',
  );
  if (manifest.officeProtocolSha256 !== undefined) {
    const info = execFileSync(
      process.execPath,
      [join(installed, 'packages/saika-node/src/archive.mjs'), 'protocol-info'],
      { encoding: 'utf8' },
    );
    assert.equal(
      JSON.parse(info).sha256,
      manifest.officeProtocolSha256,
      'The installed office SDK differs from the distribution manifest',
    );
  }
  await mkdir(state, { mode: 0o700 });
  certificates(state);
  const read = (name) => readFile(join(state, name));
  const identity = { workspaceId: randomUUID(), meetId: randomUUID(), principalId: randomUUID() };
  const key = await read('client.key'),
    cert = await read('client.pem'),
    ca = await read('ca.pem');
  const token = randomBytes(32).toString('hex'),
    now = new Date().toISOString();
  const reserved = createServer();
  reserved.listen(0, '127.0.0.1');
  await once(reserved, 'listening');
  const { port } = reserved.address();
  await new Promise((done) => reserved.close(done));
  const { workspaceId, meetId, principalId } = identity;
  const config = {
    workspaceId,
    meetId,
    profileId: randomUUID(),
    mode: 'ACTIVE',
    host: '127.0.0.1',
    port,
    ca: 'ca.pem',
    cert: 'server.pem',
    key: 'server.key',
    grants: 'grants.json',
    database: 'state.sqlite',
    blobQuotaBytes: 4194304,
    uploadLifetimeMs: 600000,
  };
  await writeFile(join(state, 'node.json'), JSON.stringify(config));
  const grant = {
    ...identity,
    permission: 'case-clerk',
    personId: randomUUID(),
    certificateFingerprint256: new X509Certificate(cert).fingerprint256,
    tokenSha256: createHash('sha256').update(token).digest('hex'),
    validFrom: now,
    validUntil: new Date(Date.now() + 600000).toISOString(),
  };
  await writeFile(join(state, 'grants.json'), JSON.stringify([grant]), { mode: 0o600 });
  const call = (path, command) =>
    new Promise((done, reject) => {
      const req = request(
        {
          host: '127.0.0.1',
          port,
          method: command ? 'POST' : 'GET',
          path: '/api/v3/' + path,
          agent: false,
          ca,
          cert,
          key,
          signal: AbortSignal.timeout(4000),
          headers: {
            authorization: 'Bearer ' + token,
            'If-Saika-Principal': principalId,
            'Content-Type': 'application/json',
          },
        },
        (res) => {
          const chunks = [];
          res.on('error', reject);
          res.on('data', (data) => chunks.push(data));
          res.on('end', () => {
            try {
              assert.equal(res.statusCode, 200);
              done(JSON.parse(Buffer.concat(chunks).toString()));
            } catch (error) {
              reject(error);
            }
          });
        },
      );
      req.once('error', reject);
      req.end(command && JSON.stringify(command));
    });
  // Reject module resolution into a parent checkout, global installation or npm cache.
  const guard = join(state, 'module-scope.mjs');
  await writeFile(
    guard,
    `import { registerHooks } from 'node:module';
    const root = ${JSON.stringify(pathToFileURL(installed).href + '/')};
    registerHooks({resolve(specifier, context, next) {
      const result = next(specifier, context);
      if (!result.url.startsWith('node:') && !result.url.startsWith(root)) throw new Error('Module outside the distribution: ' + result.url);
      return result;
    }});`,
  );
  const cli = join(installed, 'packages', 'saika-node', 'src', 'main.mjs');
  const configPath = join(state, 'node.json');
  const start = async (filename = configPath) => {
    child = spawn(
      process.execPath,
      ['--no-global-search-paths', '--import', pathToFileURL(guard).href, cli, '--config', filename],
      {
        cwd: installed,
        stdio: ['ignore', 'ignore', 'pipe'],
        env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', NODE_COMPILE_CACHE: '' },
      },
    );
    let errors = '';
    child.stderr.on('data', (bytes) => {
      errors = (errors + bytes.toString()).slice(-2048);
    });
    const until = Date.now() + 20000;
    while (Date.now() < until) {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error('Service startup failed: ' + errors);
      try {
        const caps = await call('capabilities');
        assert.equal(caps.workspaceId, workspaceId);
        assert.equal(caps.principalId, principalId);
        return;
      } catch (error) {
        if (!['ECONNREFUSED', 'ECONNRESET'].includes(error.code)) throw error;
        await wait(100);
      }
    }
    throw new Error('Timed out waiting for the installed service.');
  };
  await start();
  const caseId = randomUUID(),
    commandId = randomUUID();
  const receipt = {
    caseId,
    caseKind: 'OTHER',
    scope: { coverage: 'MEET', meetId, eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
    reportedByRef: null,
    facts: 'Test filing for the venue office.',
    requestedRelief: null,
    evidenceRefs: [],
    receiptEvidence: { occurredAt: now, recordedAt: now, uncertaintyMs: null, basis: 'RECEIPT', evidenceRefs: [] },
    reporterDescription: null,
    representation: null,
    receivedByPersonId: randomUUID(),
    incidentTime: null,
    reportedTime: null,
    synchronizedAt: null,
    language: 'en',
    medium: 'PAPER',
    sourceReceiptNumber: null,
  };
  const result = await call('commands', {
    schemaVersion: '3.0',
    workspaceId,
    commandId,
    targetId: caseId,
    operation: 'RecordCaseReceipt',
    expiresAt: grant.validUntil,
    payload: receipt,
  });
  assert.equal(result.phase, 'COMMITTED');
  assert.equal(result.resultRef.id, caseId);
  await stop();
  await start();
  const current = await call('resources/cases/' + caseId);
  assert.equal(current.caseId, caseId);
  assert.equal(current.facts, receipt.facts);
  assert.equal(current.receivedByPersonId, receipt.receivedByPersonId);
  assert.equal(current.enteredByPrincipalId, principalId);
  assert.equal(current.enteredByPersonId, grant.personId);
  assert.equal(current.caseRevision, '1');
  assert.equal(current.admissibility, 'UNDECIDED');
  assert.equal((await call('commands/' + commandId)).resultRef.id, caseId);
  const runOfficeCli = (script, ...args) =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [
          '--no-global-search-paths',
          '--import',
          pathToFileURL(guard).href,
          join(installed, 'packages/saika-node/src', script),
          ...args,
        ],
        { encoding: 'utf8', env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', NODE_COMPILE_CACHE: '' } },
      ),
    );
  const independentReceipt = join(state, 'filing.json');
  await writeFile(independentReceipt, JSON.stringify(await call('resources/cases/' + caseId + '?revision=1')), {
    mode: 0o600,
  });
  const backupDirectory = join(state, 'office-backup');
  await stop();
  const database = join(state, 'state.sqlite');
  const retainedConfig = join(state, 'retained-node.json');
  await rename(configPath, retainedConfig);
  const originalDatabase = await readFile(database);
  await assert.rejects(start(), /Configuration file is missing[\s\S]*archive\.mjs create/);
  assert.deepEqual(await readFile(database), originalDatabase);
  const saved = runOfficeCli('archive.mjs', 'create', database, backupDirectory);
  const checked = runOfficeCli(
    'archive.mjs',
    'verify',
    backupDirectory,
    '--sha256',
    saved.file.sha256,
    '--receipt',
    independentReceipt,
  );
  assert.deepEqual(checked.verifiedReceipts, [current.receiptNumber]);
  assert.equal(checked.metadata.workspaceId, workspaceId);
  assert.equal(checked.metadata.meetId, meetId);
  const mismatchedConfig = join(state, 'other-workspace.json');
  await writeFile(mismatchedConfig, JSON.stringify({ ...config, workspaceId: randomUUID() }));
  await assert.rejects(start(mismatchedConfig), /different workspace or meet/);
  assert.deepEqual(await readFile(database), originalDatabase);
  await rename(retainedConfig, configPath);
  await start();
  assert.deepEqual(
    await call('resources/cases/' + caseId + '?revision=1'),
    JSON.parse(await readFile(independentReceipt, 'utf8')),
  );
  const drill = runOfficeCli('recovery-drill.mjs', join(state, 'recovery-drill'));
  assert.equal(drill.state, 'RECOVERY_HOLD');
  assert.deepEqual(drill.recoveredOriginals, ['PAPER-001']);
  assert.deepEqual(drill.outsideBackup, ['PAPER-002']);
  if (values['sqlite-manifest']) {
    const buildEvidence = execFileSync(
      process.execPath,
      [
        join(installed, 'packages/saika-node/src/sqlite-build-check.mjs'),
        '--database',
        join(state, 'state.sqlite'),
        '--manifest',
        resolve(base, values['sqlite-manifest']),
        '--sha256',
        values['sqlite-sha256'],
      ],
      { encoding: 'utf8' },
    );
    console.log(buildEvidence.trim());
  }
  await stop();
  const keptFiles = ['state.sqlite', 'node.json', 'grants.json', 'server.key', 'server.pem', 'ca.pem'];
  const fingerprints = () =>
    Promise.all(
      keptFiles.map(async (name) =>
        createHash('sha256')
          .update(await read(name))
          .digest('hex'),
      ),
    );
  const beforeRemoval = await fingerprints();
  // Only this disposable extracted program is removed. All operator state is in its sibling directory.
  await rm(installed, { recursive: true });
  assert.deepEqual(await fingerprints(), beforeRemoval, 'Removing the program changed retained office files');
  tar('-xzf', archive, '-C', work);
  assert.deepEqual(
    runOfficeCli(
      'archive.mjs',
      'verify',
      backupDirectory,
      '--sha256',
      saved.file.sha256,
      '--receipt',
      independentReceipt,
    ),
    checked,
  );
  const exhibits = runOfficeCli(
    'archive.mjs',
    'verify',
    join(drill.directory, 'backup'),
    '--sha256',
    drill.archiveSha256,
  );
  assert.equal(exhibits.metadata.verifiedBlobs, 1);
  console.log(
    `${process.platform} ${process.arch}, Node ${process.versions.node}, ${files.length} regular files: SHA-256 and packaged manual links verified, fresh startup, mTLS filing, durable lookup after restart, missing configuration, offline identity and receipt comparison, rejection of a different workspace, restart with the retained configuration and offline recovery drill passed. Removing the installed program preserved the ledger and credentials. A fresh copy verified the archived receipt and exhibit offline.`,
  );
} finally {
  try {
    await stop();
  } finally {
    await rm(work, { recursive: true, force: true });
  }
}
