// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import fixtures from '@sasakiuri/saika-protocol/v3/contracts/command-shape-fixtures.json' with { type: 'json' };
import operations from '@sasakiuri/saika-protocol/v3/contracts/operation-registry.json' with { type: 'json' };

import { permissions } from '../src/auth.mjs';
import { checkLedgerFile } from '../src/ledger-format.mjs';
import { NodeStore } from '../src/node-store.mjs';
import { authorityPayloadDigest, receiptScopeKey } from '../src/procedure-validation.mjs';
import { acquireWriterLease } from '../src/writer-lease.mjs';

function directory(t) {
  const root = process.env.SAIKA_TEST_WORKDIR ?? fileURLToPath(new URL('../../../.local/', import.meta.url));
  mkdirSync(root, { recursive: true });
  const dir = mkdtempSync(join(root, 'writer-lease-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const childScript = `
  const {acquireWriterLease} = await import(process.argv[1]);
  let lease;
  process.on('message', () => {
    try { lease = acquireWriterLease(process.argv[2]); process.send('held'); }
    catch (error) { process.send(error.message); }
  });
  process.send('ready');
`;

async function contender(t, ledger) {
  const child = spawn(
    process.execPath,
    ['--input-type=module', '-e', childScript, new URL('../src/writer-lease.mjs', import.meta.url).href, ledger],
    {
      stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
    },
  );
  const exited = once(child, 'exit');
  async function stop() {
    child.kill('SIGKILL');
    await exited;
  }
  t.after(stop);
  const receive = () => once(child, 'message', { signal: AbortSignal.timeout(10_000) }).then(([message]) => message);
  assert.equal(await receive(), 'ready');
  return {
    acquire() {
      const reply = receive();
      child.send('acquire');
      return reply;
    },
    stop,
  };
}

test('only one process wins first creation through two directory names and its death releases the lease', async (t) => {
  const dir = directory(t);
  const store = join(dir, 'store');
  const alias = join(dir, 'alias');
  mkdirSync(store);
  symlinkSync(store, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const ledger = join(store, 'records.sqlite');
  const contenders = await Promise.all([contender(t, ledger), contender(t, join(alias, 'records.sqlite'))]);
  const replies = await Promise.all(contenders.map((child) => child.acquire()));
  const held = replies.indexOf('held');
  assert.notEqual(held, -1, JSON.stringify(replies));
  assert.match(replies[1 - held], /already owns/);
  assert.equal(existsSync(ledger), false);
  await contenders[held].stop();
  assert.equal(await contenders[1 - held].acquire(), 'held');
  await contenders[1 - held].stop();
  const db = new DatabaseSync(ledger + '.writer-lock.sqlite', { readOnly: true });
  try {
    assert.deepEqual(db.prepare('SELECT name FROM sqlite_schema').all(), []);
  } finally {
    db.close();
  }
});

test('retiring a stopped office writer seals its existing lock and keeps the original ledger readable', (t) => {
  const dir = directory(t);
  const database = join(dir, 'old.sqlite'),
    config = { database, workspaceId: randomUUID(), meetId: randomUUID(), profileId: randomUUID(), mode: 'ACTIVE' };
  const profile = join(dir, 'old.json');
  const run = (reason) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../src/retire-writer.mjs', import.meta.url)), '--config', profile, '--reason', reason],
      { encoding: 'utf8' },
    );
  writeFileSync(profile, JSON.stringify({ ...config, database: 'old.sqlite' }));
  const store = new NodeStore(config);
  try {
    store.db.exec(
      'CREATE TABLE saika_active_service_identities(profile_id TEXT,key_sha256 TEXT,PRIMARY KEY(profile_id,key_sha256)) STRICT',
    );
    store.db.prepare('INSERT INTO saika_active_service_identities VALUES(?,?)').run(config.profileId, 'a'.repeat(64));
    assert.match(run('Archive the retired installation').stderr, /already owns/);
  } finally {
    store.close();
  }
  const bytes = readFileSync(database);
  writeFileSync(profile, JSON.stringify({ ...config, database: 'old.sqlite', meetId: randomUUID() }));
  assert.match(run('Archive the retired installation').stderr, /workspace or meet/);
  writeFileSync(profile, JSON.stringify({ ...config, database: 'old.sqlite', profileId: randomUUID() }));
  assert.match(run('Archive the retired installation').stderr, /profile/);
  writeFileSync(profile, JSON.stringify({ ...config, database: 'old.sqlite' }));
  const first = run('Archive the retired installation');
  assert.equal(first.status, 0, first.stderr);
  const record = JSON.parse(first.stdout);
  assert.equal(record.state, 'RETIRED_TO_READ_ONLY');
  assert.equal(record.profileId, config.profileId);
  assert.deepEqual(JSON.parse(run(record.reason).stdout), record);
  assert.match(run('change the prior decision').stderr, /different retirement/);
  assert.throws(() => new NodeStore(config), /retired/);
  assert.throws(() => new NodeStore({ ...config, profileId: randomUUID() }), /retired/);
  new NodeStore({ ...config, mode: 'REPLAY' }).close();
  assert.deepEqual(readFileSync(database), bytes);
});

test('a file alias resolves to the same writer and ambiguous or broken links fail closed', (t) => {
  const dir = directory(t);
  const ledger = join(dir, 'records.sqlite');
  const alias = join(dir, 'alias.sqlite');
  writeFileSync(ledger, '');
  const owner = acquireWriterLease(ledger);
  try {
    if (process.platform !== 'win32') {
      symlinkSync(ledger, alias);
      assert.throws(() => acquireWriterLease(alias), /already owns/);
      unlinkSync(alias);
      symlinkSync(join(dir, 'missing'), alias);
      assert.throws(() => acquireWriterLease(alias), { code: 'ENOENT' });
      unlinkSync(alias);
    }
    linkSync(ledger, alias);
    assert.throws(() => acquireWriterLease(alias), /one hard link/);
  } finally {
    owner.close();
    owner.close();
  }
});

test('read-only recovery and replay open the ledger without creating or taking a writer lease', (t) => {
  const dir = directory(t);
  const config = {
    database: join(dir, 'records.sqlite'),
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    blobQuotaBytes: 1024,
    uploadLifetimeMs: 60_000,
  };
  const active = new NodeStore({ ...config, mode: 'ACTIVE' });
  try {
    assert.throws(() => new NodeStore({ ...config, mode: 'ACTIVE' }), /already owns/);
    const reader = new NodeStore({ ...config, mode: 'RECOVERY' });
    reader.close();
  } finally {
    active.close();
  }
  const lockFile = config.database + '.writer-lock.sqlite';
  unlinkSync(lockFile);
  for (const mode of ['RECOVERY', 'REPLAY']) {
    const reader = new NodeStore({ ...config, mode });
    reader.close();
    assert.equal(existsSync(lockFile), false);
  }
});

function ledgerConfig(dir) {
  return {
    database: join(dir, 'records.sqlite'),
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    mode: 'ACTIVE',
    blobQuotaBytes: 1024,
  };
}

function fileContents(dir) {
  return new Map(readdirSync(dir).map((name) => [name, readFileSync(join(dir, name))]));
}

test('refuses active startup on a broken foreign key in the committed WAL or checkpointed ledger', (t) => {
  const config = ledgerConfig(directory(t));
  new NodeStore(config).close();
  const db = new DatabaseSync(config.database);
  try {
    db.exec('PRAGMA wal_autocheckpoint=0; PRAGMA foreign_keys=OFF');
    db.prepare('INSERT INTO blob_chunks VALUES(?, ?, 0, ?)').run(
      config.workspaceId,
      randomUUID(),
      Buffer.from('paper'),
    );
    const main = readFileSync(config.database);
    const wal = readFileSync(config.database + '-wal');
    assert.throws(() => new NodeStore(config).close(), /foreign key check failed/i);
    assert.deepEqual(readFileSync(config.database), main);
    assert.deepEqual(readFileSync(config.database + '-wal'), wal);
  } finally {
    db.close();
  }
  const checkpointed = readFileSync(config.database);
  assert.throws(() => new NodeStore(config).close(), /foreign key check failed/i);
  assert.deepEqual(readFileSync(config.database), checkpointed);
});

test('preflight sees the complete committed WAL while another connection keeps the ledger open', (t) => {
  const config = ledgerConfig(directory(t));
  new NodeStore(config).close();
  const writer = new DatabaseSync(config.database);
  try {
    writer.exec('PRAGMA wal_autocheckpoint=0; CREATE TABLE saika_recovery_hold(reason TEXT) STRICT');
    assert.ok(existsSync(config.database + '-wal'));
    assert.throws(() => checkLedgerFile(config), /restored archive requires recovery mode/);
    checkLedgerFile({ ...config, mode: 'RECOVERY' });
  } finally {
    writer.close();
  }
});

test('inspects the active office ledger schema inside a single SQLite read transaction', (t) => {
  const config = ledgerConfig(directory(t));
  const store = new NodeStore(config);
  try {
    store.db.exec("PRAGMA wal_autocheckpoint=0; INSERT INTO commands VALUES ('stamp','clerk','digest','receipt')");
    assert.ok(existsSync(config.database + '-wal'));

    const reads = [];
    const prepare = DatabaseSync.prototype.prepare;
    t.mock.method(DatabaseSync.prototype, 'prepare', function (sql, ...args) {
      if (sql === 'PRAGMA application_id' || sql === 'PRAGMA user_version') reads.push(this.isTransaction);
      return prepare.call(this, sql, ...args);
    });
    checkLedgerFile({ ...config, mode: 'RECOVERY' });
    assert.ok(reads.length >= 2);
    assert.ok(reads.every(Boolean), 'a checkpoint can change the main file while the format is being inspected');
  } finally {
    store.close();
  }
});

test('refuses a foreign SQLite database without creating a lease, checkpointing its WAL or altering its bytes', (t) => {
  const dir = directory(t);
  const config = ledgerConfig(dir);
  const other = new DatabaseSync(config.database);
  try {
    other.exec("CREATE TABLE other_app(value); INSERT INTO other_app VALUES('first')");
    const rollbackJournal = fileContents(dir);
    assert.throws(() => new NodeStore(config), /ledger format/);
    assert.deepEqual(fileContents(dir), rollbackJournal);
    other.exec(
      "PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0; INSERT INTO other_app VALUES('pending checkpoint')",
    );
    const walJournal = fileContents(dir);
    assert.ok(walJournal.has('records.sqlite-wal'));
    assert.throws(() => new NodeStore(config), /ledger format/);
    assert.deepEqual(fileContents(dir), walJournal);
  } finally {
    other.close();
  }
});

test('commits the identity and schema together, and releases the writer on a failed or wrong-scope start', (t) => {
  const dir = directory(t);
  const config = ledgerConfig(dir);
  assert.throws(() => new NodeStore({ ...config, blobQuotaBytes: -1 }), /quota/);
  const emptyDb = new DatabaseSync(config.database, { readOnly: true });
  try {
    assert.equal(emptyDb.prepare('PRAGMA application_id').get().application_id, 0);
    assert.equal(emptyDb.prepare('PRAGMA user_version').get().user_version, 0);
    assert.deepEqual(emptyDb.prepare('SELECT name FROM sqlite_schema').all(), []);
  } finally {
    emptyDb.close();
  }
  new NodeStore(config).close();
  const original = fileContents(dir);
  for (const changed of [{ workspaceId: randomUUID() }, { meetId: randomUUID() }]) {
    assert.throws(() => new NodeStore({ ...config, ...changed }), /different workspace or meet/);
    assert.deepEqual(fileContents(dir), original);
  }
  new NodeStore(config).close();
  const malformed = new DatabaseSync(config.database);
  malformed.exec('DROP TABLE case_entries');
  malformed.close();
  const partial = fileContents(dir);
  assert.throws(() => new NodeStore(config), /tables are missing/);
  assert.deepEqual(fileContents(dir), partial);
});

test('reopens a stamped ledger and retains committed WAL data following abrupt writer death', (t) => {
  const config = ledgerConfig(directory(t));
  const script = `
    const { NodeStore } = await import(process.argv[1]);
    const store = new NodeStore(JSON.parse(process.argv[2]));
    store.db.exec("PRAGMA wal_autocheckpoint=0; INSERT INTO commands VALUES ('saved','clerk','digest','saved')");
    process.kill(process.pid, 'SIGKILL');
  `;
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      script,
      new URL('../src/node-store.mjs', import.meta.url).href,
      JSON.stringify(config),
    ],
    { encoding: 'utf8' },
  );
  assert.notEqual(child.status, 0);
  assert.ok(existsSync(config.database + '-wal'), child.stderr);
  const store = new NodeStore(config);
  try {
    assert.equal(store.db.prepare('SELECT id FROM commands').get().id, 'saved');
  } finally {
    store.close();
  }
});

test('death before commit leaves no filing or acknowledgement and allows exactly one receipt on retry', (t) => {
  const config = ledgerConfig(directory(t));
  const principal = {
    workspaceId: config.workspaceId,
    meetId: config.meetId,
    principalId: randomUUID(),
    permission: 'case-clerk',
  };
  const cmd = structuredClone(fixtures.find((row) => row.operation === 'RecordCaseReceipt').value);
  cmd.workspaceId = config.workspaceId;
  cmd.payload.scope.meetId = config.meetId;
  cmd.expiresAt = new Date(Date.now() + 60000).toISOString();
  const body = JSON.stringify(cmd);
  const script = `
    import { writeSync } from 'node:fs';
    const { NodeStore } = await import(process.argv[1]);
    const store = new NodeStore(JSON.parse(process.argv[2]));
    store.db.function('crash_before_commit', () => {
      writeSync(1, 'transaction interrupted');
      process.kill(process.pid, 'SIGKILL');
    });
    store.db.exec('CREATE TEMP TRIGGER interrupt_receipt AFTER INSERT ON commands BEGIN SELECT crash_before_commit(); END');
    const ack = store.submit(JSON.parse(process.argv[3]), Buffer.from(process.argv[4]));
    writeSync(1, JSON.stringify(ack));
  `;
  const child = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      script,
      new URL('../src/node-store.mjs', import.meta.url).href,
      JSON.stringify(config),
      JSON.stringify(principal),
      body,
    ],
    { encoding: 'utf8', timeout: 15000 },
  );
  assert.ifError(child.error);
  assert.notEqual(child.status, 0);
  assert.equal(child.stdout, 'transaction interrupted', child.stderr);
  const store = new NodeStore(config);
  try {
    const caseId = cmd.payload.caseId;
    assert.throws(() => store.result(principal, cmd.commandId), { code: 'NOT_FOUND' });
    assert.throws(() => store.cases.get(config.workspaceId, principal, caseId), { code: 'NOT_FOUND' });
    const saved = store.submit(principal, Buffer.from(body));
    assert.equal(saved.phase, 'COMMITTED');
    assert.equal(saved.replayed, false);
    const receipt = store.cases.get(config.workspaceId, principal, caseId);
    assert.deepEqual(store.submit(principal, Buffer.from(body)), { ...saved, replayed: true });
    assert.deepEqual(store.cases.get(config.workspaceId, principal, caseId), receipt);
    assert.deepEqual(store.cases.list(config.workspaceId, principal, null, 10), [caseId]);
  } finally {
    store.close();
  }
});

test('concurrent office receipts acknowledge a durable group, retain individual conflicts and recheck the clerk', async (t) => {
  const config = ledgerConfig(directory(t));
  const store = new NodeStore(config);
  try {
    const clerk = {
      workspaceId: config.workspaceId,
      meetId: config.meetId,
      permission: 'case-clerk',
      principalId: randomUUID(),
    };
    const filing = () => {
      const cmd = structuredClone(fixtures.find((row) => row.operation === 'RecordCaseReceipt').value);
      cmd.commandId = randomUUID();
      cmd.targetId = cmd.payload.caseId = randomUUID();
      cmd.workspaceId = config.workspaceId;
      cmd.payload.scope.meetId = config.meetId;
      cmd.expiresAt = new Date(Date.now() + 60000).toISOString();
      return cmd;
    };
    const submit = (cmd, identify = () => clerk) =>
      store.submitRequest(clerk, Buffer.from(JSON.stringify(cmd)), identify);
    const first = filing(),
      second = filing();
    // A deferred constraint fails at the outer commit, after both inserts have succeeded.
    store.db.exec(`
      CREATE TABLE test_commit_parent(id TEXT PRIMARY KEY);
      CREATE TABLE test_commit_child(id TEXT REFERENCES test_commit_parent(id) DEFERRABLE INITIALLY DEFERRED);
      CREATE TEMP TRIGGER test_commit_failure AFTER INSERT ON commands WHEN NEW.id='${second.commandId}'
        BEGIN INSERT INTO test_commit_child VALUES (NEW.id); END;
    `);
    const failed = await Promise.allSettled([submit(first), submit(second)]);
    assert.deepEqual(
      failed.map((item) => item.status),
      ['rejected', 'rejected'],
    );
    for (const cmd of [first, second]) {
      assert.throws(() => store.result(clerk, cmd.commandId), { code: 'NOT_FOUND' });
      assert.throws(() => store.cases.get(config.workspaceId, clerk, cmd.targetId), { code: 'NOT_FOUND' });
    }
    store.db.exec('DROP TRIGGER test_commit_failure');
    const disputed = {
      ...first,
      commandId: randomUUID(),
      payload: { ...first.payload, facts: 'A different original.' },
    };
    const expired = { ...filing(), expiresAt: new Date(0).toISOString() };
    const reassigned = filing(),
      replacement = { ...clerk, principalId: randomUUID() };
    let current = clerk;
    const requests = [
      submit(first),
      submit(first),
      submit(disputed),
      submit(expired),
      submit(reassigned, () => current),
      submit(second),
    ];
    current = replacement;
    const [saved, replay, conflict, stale, changed, other] = await Promise.allSettled(requests);
    assert.equal(saved.value.replayed, false);
    assert.deepEqual(replay.value, { ...saved.value, replayed: true });
    assert.equal(conflict.reason.code, 'CASE_RECEIPT_CONFLICT');
    assert.equal(stale.reason.code, 'COMMAND_EXPIRED');
    assert.equal(changed.reason.code, 'PRINCIPAL_CHANGED');
    assert.equal(other.value.phase, 'COMMITTED');
    assert.equal(store.result(clerk, disputed.commandId).phase, 'REJECTED');
    assert.equal(store.db.prepare('SELECT count(*) AS n FROM case_receipt_conflicts').get().n, 1);
    for (const cmd of [expired, reassigned])
      assert.throws(() => store.result(clerk, cmd.commandId), { code: 'NOT_FOUND' });
    await assert.rejects(submit(disputed), { recordedProblem: conflict.reason.recordedProblem });
  } finally {
    store.close();
  }
});

test('concurrent filings keep each transaction within the aggregate source-byte budget', async (t) => {
  const config = ledgerConfig(directory(t));
  const store = new NodeStore(config);
  try {
    const clerk = {
      workspaceId: config.workspaceId,
      meetId: config.meetId,
      principalId: randomUUID(),
      permission: 'case-clerk',
    };
    const example = fixtures.find((row) => row.operation === 'RecordCaseReceipt').value;
    const aggregate = store.db.prepare('SELECT COALESCE(SUM(length(source_command)),0) AS bytes FROM case_receipts');
    const batches = [];
    let stored = 0;
    const exec = store.db.exec.bind(store.db);
    t.mock.method(store.db, 'exec', (sql) => {
      exec(sql);
      if (sql === 'COMMIT') {
        const total = aggregate.get().bytes;
        batches.push(total - stored);
        stored = total;
      }
    });
    const sources = Array.from({ length: 36 }, () => {
      const cmd = structuredClone(example);
      cmd.commandId = randomUUID();
      cmd.targetId = cmd.payload.caseId = randomUUID();
      cmd.workspaceId = config.workspaceId;
      cmd.expiresAt = new Date(Date.now() + 60_000).toISOString();
      Object.assign(cmd.payload, {
        caseKind: 'OTHER',
        facts: '議事録の訂正を申し出ました。'.repeat(138),
        requestedRelief: '出席簿を確認してください。'.repeat(142),
        reporterDescription: '資料を提出した会議の書記です。'.repeat(125),
      });
      cmd.payload.scope.meetId = config.meetId;
      return Buffer.from(JSON.stringify(cmd));
    });
    const results = await Promise.all(sources.map((bytes) => store.submitRequest(clerk, bytes, () => clerk)));
    assert.ok(results.every((result) => result.phase === 'COMMITTED'));
    assert.ok(
      batches.every((size) => size <= 512 * 1024),
      'one filing transaction exceeded 512 KiB of source bytes: ' + batches,
    );
    assert.equal(
      stored,
      sources.reduce((sum, source) => sum + source.length, 0),
    );
    assert.deepEqual(
      store.db
        .prepare('SELECT source_command FROM case_receipts ORDER BY rowid')
        .all()
        .map((row) => Buffer.from(row.source_command)),
      sources,
    );
  } finally {
    store.close();
  }
});

test('an initialized procedure owner and epoch cannot be reassigned by changing the configuration', (t) => {
  const config = {
    database: join(directory(t), 'procedure.sqlite'),
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    blobQuotaBytes: 1024,
    uploadLifetimeMs: 60000,
    mode: 'ACTIVE',
  };
  new NodeStore(config).close();
  for (const mode of ['ACTIVE', 'RECOVERY']) {
    for (const mismatch of [{ nodeId: randomUUID() }, { ownerEpoch: randomUUID() }]) {
      assert.throws(() => new NodeStore({ ...config, mode, ...mismatch }), /Procedure owner identity differs/);
    }
    new NodeStore({ ...config, mode }).close();
  }
});

test('every operation marked implemented is reachable under the scoped records-service capabilities', (t) => {
  const config = {
    database: join(directory(t), 'registry.sqlite'),
    meetCloseout: {
      archiveDirectory: 'verified-archive',
      statementFile: 'signed-closeout.json',
      custodianPublicKeyFile: 'custodian.pem',
      originalFiles: [],
    },
    workspaceId: randomUUID(),
    meetId: randomUUID(),
    nodeId: randomUUID(),
    ownerEpoch: randomUUID(),
    mode: 'ACTIVE',
    blobQuotaBytes: 1024,
    uploadLifetimeMs: 60000,
  };
  config.receiptDeskRegisters = [
    {
      scope: { meetId: config.meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] },
      desks: [{ deskId: config.nodeId, storeEpoch: config.ownerEpoch, channel: 'Office', source: 'LOCAL' }],
    },
  ];
  const scopeId = randomUUID();
  config.receiptDeskRegisters[0].scopeId = scopeId;
  const scope = config.receiptDeskRegisters[0].scope;
  config.scheduledRuns = [
    {
      scope,
      run: {
        runId: randomUUID(),
        cellId: randomUUID(),
        planId: randomUUID(),
        ruleManifestId: randomUUID(),
        currentStepId: randomUUID(),
        state: 'PLANNED',
        lifecycleEpoch: '0',
        controlRevision: '0',
        blockingConditionIds: [],
      },
    },
  ];

  const venue = { venueId: randomUUID(), sourceEpoch: randomUUID(), entryIds: [randomUUID()] };
  config.venueResultRegisters = [
    {
      scopeId,
      scope,
      venues: [venue],
      ruleDependencies: [{ kind: 'RULE', id: randomUUID(), revision: '1', digest: 'sha256:' + 'a'.repeat(64) }],
    },
  ];
  const principal = { principalId: randomUUID(), workspaceId: config.workspaceId, meetId: config.meetId };
  const approvals = Object.keys(operations).map((operation) => ({
    ...principal,
    operation,
    validFrom: new Date(Date.now() - 60000).toISOString(),
    validUntil: new Date(Date.now() + 60000).toISOString(),
  }));
  // A venue official seals capture segments only under a registered collection plan and an appointment
  // that includes SubmitCaptureSeal (ArchivedCollectionSeals.canRecord). Establish both through commands.
  const sealOfficial = { personId: randomUUID(), appointmentId: randomUUID(), appointmentGeneration: '0' };
  let store = new NodeStore(config);
  try {
    const submit = (permission, operation, payload, targetId = randomUUID(), authorityApprovals = []) => {
      const cmd = {
        schemaVersion: '3.0',
        operation,
        commandId: randomUUID(),
        targetId,
        workspaceId: config.workspaceId,
        expiresAt: new Date(Date.now() + 60000).toISOString(),
        payload,
      };
      const reply = store.submit({ ...principal, permission, authorityApprovals }, Buffer.from(JSON.stringify(cmd)));
      assert.equal(reply.phase, 'COMMITTED', JSON.stringify(reply));
    };
    const upload = (bytes, mediaType) => {
      const file = {
        uploadId: randomUUID(),
        expectedDigest: 'sha256:' + createHash('sha256').update(bytes).digest('hex'),
        expectedSize: String(bytes.length),
        mediaType,
        scope,
      };
      submit('evidence-submitter', 'BeginBlobUpload', file);
      store.blobs.put(config.workspaceId, principal.principalId, file.uploadId, 0, bytes.length, bytes);
      const { uploadId, expectedDigest, expectedSize } = file;
      submit('evidence-submitter', 'CompleteBlobUpload', { uploadId, expectedDigest, expectedSize });
      return expectedDigest;
    };
    const plan = {
      workspaceId: config.workspaceId,
      meetId: config.meetId,
      planId: randomUUID(),
      scopeId,
      runId: config.scheduledRuns[0].run.runId,
      revision: '1',
      segments: [
        {
          segmentId: randomUUID(),
          attemptId: randomUUID(),
          bindingId: randomUUID(),
          sourceInstanceId: randomUUID(),
          sourceGeneration: randomUUID(),
          streamId: randomUUID(),
          firstSeq: '1',
          requirement: 'REQUIRED',
          closureBasisAllowed: ['DEVICE_SEAL'],
        },
      ],
    };
    const planDigest = upload(Buffer.from(JSON.stringify(plan)), 'application/vnd.saika.collection-plan+json');
    const filing = structuredClone(fixtures.find((f) => f.operation === 'RecordCaseReceipt').value.payload);
    Object.assign(filing, { caseId: randomUUID(), scope, evidenceRefs: [{ kind: 'DOCUMENT', digest: planDigest }] });
    submit('case-clerk', 'RecordCaseReceipt', filing, filing.caseId);
    config.scheduledRuns[0].collectionPlan = { caseId: filing.caseId, planDigest };

    const instrument = upload(Buffer.from('Appointment instrument'), 'text/plain');
    const refs = [{ kind: 'DOCUMENT', digest: instrument }];
    const { appointment } = structuredClone(
      fixtures.find((f) => f.operation === 'RegisterOfficialAppointment').value.payload,
    );
    const authorityId = randomUUID();
    Object.assign(appointment, {
      appointmentId: sealOfficial.appointmentId,
      personId: sealOfficial.personId,
      generation: sealOfficial.appointmentGeneration,
      scope,
      validFrom: new Date(Date.now() - 60000).toISOString(),
      validUntil: new Date(Date.now() + 600000).toISOString(),
      appointingAuthorityId: authorityId,
      instrumentRefs: refs,
      eligibleFunctions: ['SubmitCaptureSeal'],
    });
    appointment.basis[0].documentDigest = instrument;
    const payload = { appointment };
    submit('authority-registrar', 'RegisterOfficialAppointment', payload, appointment.appointmentId, [
      {
        ...principal,
        authorityId,
        operation: 'RegisterOfficialAppointment',
        payloadDigest: authorityPayloadDigest(payload),
        validFrom: new Date(Date.now() - 60000).toISOString(),
        validUntil: new Date(Date.now() + 60000).toISOString(),
        verifiedByPersonId: randomUUID(),
        verificationMethod: 'Synthetic appointment check',
        evidenceRefs: refs,
        qualificationEvidenceRefs: refs,
        compatibilityEvidenceRefs: refs,
      },
    ]);
  } finally {
    store.close();
  }
  store = new NodeStore(config);
  try {
    const grants = [...permissions].flatMap((permission) =>
      store.supportedCommands({
        ...principal,
        permission,
        ...(['candidate-preparer', 'result-reviewer', 'result-publisher', 'venue-result-submitter'].includes(
          permission,
        ) && {
          scopeId,
          scopeDigest: receiptScopeKey(scope),
        }),
        ...(permission === 'candidate-preparer' && { prepareCandidates: true }),
        authorityApprovals: approvals,
        caseIds: [randomUUID()],
        personId: randomUUID(),
        referralOwner: { nodeId: config.nodeId, epoch: config.ownerEpoch },
        ...(permission === 'venue-result-submitter' && {
          venueId: venue.venueId,
          sourceEpoch: venue.sourceEpoch,
          ...sealOfficial,
        }),
      }),
    );
    assert.deepEqual(
      [...new Set(grants)].sort(),
      Object.keys(operations)
        .filter((op) => operations[op].status === 'IMPLEMENTED')
        .sort(),
    );
  } finally {
    store.close();
  }
});
