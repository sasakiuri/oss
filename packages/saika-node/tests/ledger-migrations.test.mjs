// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The ledger migrations are part of the ledger format. tests/ledger-migrations.json lists the published ones;
// add a migration instead of editing one (README, "Ledger schema").
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

import { NodeStore } from '../src/app/node-store.mjs';
import { ledgerVersion, migrations } from '../src/ledger/schema.mjs';
import { createArchive, restoreArchive } from '../src/records/archive/archive-snapshot.mjs';

import { createVersionOneLedger } from './support/version-one-ledger.mjs';
import { testDirectory } from './support/work-dir.mjs';

const migrationDirectory = new URL('../src/ledger/migrations/', import.meta.url);
/** @type {{ version: number, name: string, file: string, sha256: string }[]} */
const published = JSON.parse(readFileSync(new URL('./ledger-migrations.json', import.meta.url), 'utf8'));

/** Module specifiers of static, side-effect and re-export statements and dynamic imports. */
function importedModules(source) {
  return [
    ...source.matchAll(/^\s*(?:import|export)\b[^;'"`]*?\bfrom\s*['"]([^'"]+)['"]/gm),
    ...source.matchAll(/^\s*import\s*['"]([^'"]+)['"]/gm),
    ...source.matchAll(/\bimport\s*\(\s*['"`]([^'"`]+)['"`]/g),
  ].map((match) => match[1]);
}

function ledger(t) {
  const dir = testDirectory(t, 'migrations');
  return { workspaceId: randomUUID(), meetId: randomUUID(), mode: 'ACTIVE', database: join(dir, 'ledger.sqlite') };
}

function read(file, query) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(query).all();
  } finally {
    db.close();
  }
}

function change(file, statements) {
  const db = new DatabaseSync(file);
  try {
    db.exec(statements);
  } finally {
    db.close();
  }
}

const schemaQuery = 'SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name';
const version = (file) => read(file, 'PRAGMA user_version')[0].user_version;

test('keeps every published migration source byte-identical', () => {
  for (const migration of published) {
    const sha256 = createHash('sha256')
      .update(readFileSync(new URL(migration.file, migrationDirectory)))
      .digest('hex');
    assert.equal(sha256, migration.sha256, `${migration.file} is published; add a new migration instead of editing it`);
  }
});

test('registers exactly the listed migrations, consecutive from version 1, one file each', () => {
  assert.deepEqual(
    migrations.map(({ version, name }) => ({ version, name })),
    published.map(({ version, name }) => ({ version, name })),
  );
  assert.deepEqual(
    migrations.map(({ version }) => version),
    migrations.map((_, index) => index + 1),
  );
  assert.equal(ledgerVersion, migrations.length);
  assert.deepEqual(
    readdirSync(migrationDirectory)
      .filter((file) => file.endsWith('.mjs'))
      .sort(),
    published.map(({ file }) => file),
  );
  for (const { version, file } of published) assert.ok(file.startsWith(String(version).padStart(3, '0') + '-'), file);
});

test('keeps migrations independent of current feature code', () => {
  assert.deepEqual(
    importedModules(
      [
        "import { a } from './a.mjs';",
        "import {\n  b,\n} from '../b.mjs';",
        "import '../c.mjs';",
        "export { d } from '../d.mjs';",
        "const e = await import('../e.mjs');",
        'const sql = `SELECT id from events`;',
      ].join('\n'),
    ).sort(),
    ['../b.mjs', '../c.mjs', '../d.mjs', '../e.mjs', './a.mjs'],
  );
  for (const { file } of published) {
    const source = readFileSync(new URL(file, migrationDirectory), 'utf8');
    assert.deepEqual(
      importedModules(source).filter(
        (specifier) => !/^(node:.+|@sasakiuri\/saika-protocol\/v3-node\/wire-digest)$/.test(specifier),
      ),
      [],
      `${file} may import only Node.js built-ins and the protocol's wire digest`,
    );
  }
});

test('a new ledger records the current version', (t) => {
  const config = ledger(t);
  new NodeStore(config).close();
  assert.equal(version(config.database), ledgerVersion);
});

test('refuses a ledger of a later version without changing it', (t) => {
  const config = ledger(t);
  new NodeStore(config).close();
  change(config.database, `PRAGMA user_version=${ledgerVersion + 1}`);
  const schema = read(config.database, schemaQuery);
  for (const mode of ['ACTIVE', 'RECOVERY'])
    assert.throws(() => new NodeStore({ ...config, mode }), /Unknown Saika Node ledger format or version/);
  assert.equal(version(config.database), ledgerVersion + 1);
  assert.deepEqual(read(config.database, schemaQuery), schema);
});

test('a failed open leaves a version 1 ledger as it was, migrations included', (t) => {
  const config = ledger(t);
  createVersionOneLedger(config);
  change(config.database, 'ALTER TABLE case_receipts DROP COLUMN recording_clock');
  const schema = read(config.database, schemaQuery);
  // The configured run is invalid, so building the stores fails after the migrations ran.
  assert.throws(() => new NodeStore({ ...config, scheduledRuns: [{ scope: {}, run: {} }] }), /Invalid Scope/);
  assert.equal(version(config.database), 1);
  assert.deepEqual(read(config.database, schemaQuery), schema);
  new NodeStore(config).close();
  assert.equal(version(config.database), ledgerVersion);
});

test('an archive of a version 1 ledger keeps its recorded version and schema digest and restores as recorded', async (t) => {
  const config = ledger(t);
  createVersionOneLedger(config);
  change(config.database, 'ALTER TABLE case_receipts DROP COLUMN recording_clock');
  const schema = read(config.database, schemaQuery);
  const archive = join(config.database, '..', 'archive');
  const manifest = await createArchive(config.database, archive);
  assert.equal(manifest.metadata.userVersion, 1);
  assert.equal(manifest.metadata.schemaSha256, createHash('sha256').update(JSON.stringify(schema)).digest('hex'));
  const restored = join(config.database, '..', 'restored');
  await restoreArchive(archive, restored, { sha256: manifest.file.sha256 });
  const recovery = { ...config, mode: 'RECOVERY', database: join(restored, 'recovery', 'ledger.sqlite3') };
  assert.equal(version(recovery.database), 1);
  assert.deepEqual(
    read(recovery.database, schemaQuery).filter((row) => row.tbl_name !== 'saika_recovery_hold'),
    schema,
  );
  const store = new NodeStore(recovery);
  try {
    assert.equal(store.cases.hasClockColumn, false);
  } finally {
    store.close();
  }
  assert.equal(version(recovery.database), 1);
});
