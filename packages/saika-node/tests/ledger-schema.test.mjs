// SPDX-License-Identifier: Apache-2.0
// The ledger schema is an external contract: archives record `schemaSha256` over the same query
// (`archive.mjs`), and older ledgers must open unchanged. A changed snapshot means a changed ledger
// format, which needs a new migration (src/ledger/schema.mjs). Refresh it only for an intended format
// change, from the repository root:
//   node --test --test-update-snapshots packages/saika-node/tests/ledger-schema.test.mjs
// Not covered here: the spectator clock, its rule editions and the simulator exchange tables of a
// personal ledger, which need a preceding meet or an enrolled exchange.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { NodeStore } from '../src/app/node-store.mjs';
import { startSolo } from '../src/app/solo.mjs';
import { bindServiceIdentity } from '../src/ledger/ledger-format.mjs';
import { ledgerVersion } from '../src/ledger/schema.mjs';
import { createArchive, restoreArchive } from '../src/records/archive/archive-snapshot.mjs';
import { openVenueAuthorityFence } from '../src/venue-sync/venue-authority-fence.mjs';

import { certificates } from './support/certificates.mjs';
import { createVersionOneLedger } from './support/version-one-ledger.mjs';
import { testDirectory } from './support/work-dir.mjs';

const schemaQuery = 'SELECT type,name,tbl_name,sql FROM sqlite_schema ORDER BY type,name';
const asText = {
  serializers: [(rows) => rows.map((r) => `${r.type} ${r.name} ON ${r.tbl_name}\n${r.sql}`).join('\n\n')],
};

function read(file, query) {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db.prepare(query).all();
  } finally {
    db.close();
  }
}

const userVersion = (file) => read(file, 'PRAGMA user_version')[0].user_version;
const readSchema = (file) => read(file, schemaQuery);

function venueIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return {
    id: randomUUID(),
    epoch: randomUUID(),
    privateKey,
    publicKey,
    keyFingerprint: createHash('sha256')
      .update(publicKey.export({ type: 'spki', format: 'der' }))
      .digest('hex'),
  };
}

/** An office configuration that enables every optional section a records office can open. */
function officeConfig(dir) {
  const workspaceId = randomUUID(),
    meetId = randomUUID(),
    nodeId = randomUUID(),
    ownerEpoch = randomUUID(),
    scopeId = randomUUID();
  const scope = { meetId, coverage: 'MEET', eventIds: [], roundIds: [], cellIds: [], attemptIds: [] };
  const self = venueIdentity(),
    peer = venueIdentity();
  return {
    database: join(dir, 'office.sqlite'),
    workspaceId,
    meetId,
    nodeId,
    ownerEpoch,
    mode: 'ACTIVE',
    blobQuotaBytes: 1024,
    uploadLifetimeMs: 60000,
    meetCloseout: {
      archiveDirectory: 'verified-archive',
      statementFile: 'signed-closeout.json',
      custodianPublicKeyFile: 'custodian.pem',
      originalFiles: [],
    },
    receiptDeskRegisters: [
      { scopeId, scope, desks: [{ deskId: nodeId, storeEpoch: ownerEpoch, channel: 'Office', source: 'LOCAL' }] },
    ],
    scheduledRuns: [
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
    ],
    venueResultRegisters: [
      {
        scopeId,
        scope,
        venues: [{ venueId: randomUUID(), sourceEpoch: randomUUID(), entryIds: [randomUUID()] }],
        ruleDependencies: [{ kind: 'RULE', id: randomUUID(), revision: '1', digest: 'sha256:' + 'a'.repeat(64) }],
      },
    ],
    exhibitionClockSheet: {
      format: 'saika.exhibition-score-clock.v1',
      openedAt: new Date(Date.now() - 1000).toISOString(),
      eventId: randomUUID(),
      cellId: randomUUID(),
      intervalOriginal: 'sha256:' + 'b'.repeat(64),
      durationMs: 60000,
      participants: [{ personId: randomUUID(), frozen: [] }],
    },
    venueSync: {
      workspaceId,
      meetId,
      self,
      privateKey: self.privateKey,
      peers: new Map([[peer.id, { ...peer, send: true, receive: true }]]),
    },
  };
}

/** Opens the office ledger and runs the schema statements that follow the open in service. */
function createOfficeLedger(dir) {
  const config = officeConfig(dir);
  new NodeStore(config).close();
  certificates(dir);
  const db = new DatabaseSync(config.database);
  try {
    bindServiceIdentity(db, { mode: 'ACTIVE', profileId: randomUUID() }, readFileSync(join(dir, 'server.pem')));
    openVenueAuthorityFence(db, config, { node: config.venueSync.self.id, epoch: config.venueSync.self.epoch });
  } finally {
    db.close();
  }
  return config;
}

test('an office ledger with every optional section keeps its recorded schema', async (t) => {
  const dir = testDirectory(t, 'schema');
  const { database } = createOfficeLedger(dir);
  const schema = readSchema(database);
  t.assert.snapshot(schema, asText);

  const manifest = await createArchive(database, join(dir, 'archive'));
  assert.equal(manifest.metadata.schemaSha256, createHash('sha256').update(JSON.stringify(schema)).digest('hex'));
  await restoreArchive(join(dir, 'archive'), join(dir, 'restored'), { sha256: manifest.file.sha256 });
  const restored = readSchema(join(dir, 'restored', 'recovery', 'ledger.sqlite3'));
  assert.deepEqual(
    restored.filter((row) => row.name !== 'saika_recovery_hold' && row.tbl_name !== 'saika_recovery_hold'),
    schema,
  );
  t.assert.snapshot(
    restored.filter((row) => row.tbl_name === 'saika_recovery_hold'),
    asText,
  );
});

test('a personal ledger keeps its recorded schema', (t) => {
  const dir = join(testDirectory(t, 'schema'), 'personal');
  const cli = fileURLToPath(new URL('../src/solo.mjs', import.meta.url));
  execFileSync(process.execPath, [cli, 'init', dir, '--person', 'Schema check', '--device', 'Simulator', '--shared'], {
    stdio: 'pipe',
  });
  const file = join(dir, 'node.json');
  const config = JSON.parse(readFileSync(file, 'utf8'));
  startSolo(config, file).close();
  t.assert.snapshot(readSchema(join(dir, config.database)), asText);
});

test('opening a version 1 ledger adds each later column and table with its current definition', async (t) => {
  // Each entry removes what a version 1 ledger written before that addition lacks. Version 1 ledgers created
  // their tables as each store opened and gained these columns through ad hoc upgrades.
  const olderLedgers = {
    'case_receipts without recording_clock': ['ALTER TABLE case_receipts DROP COLUMN recording_clock'],
    'archived_result_inputs without decode_problem and equivalence': [
      'DROP INDEX quarantined_archive_sources',
      'ALTER TABLE archived_result_inputs DROP COLUMN equivalence',
      'ALTER TABLE archived_result_inputs DROP COLUMN decode_problem',
    ],
    'archived_result_inputs without equivalence': ['ALTER TABLE archived_result_inputs DROP COLUMN equivalence'],
    'venue_transport_status without last_shutdown': ['ALTER TABLE venue_transport_status DROP COLUMN last_shutdown'],
    'venue_events without venue_ranges': [
      'DROP TRIGGER extend_venue_ranges',
      'DROP TABLE venue_ranges',
      "INSERT INTO venue_events VALUES('venue','epoch',2,'case','1','digest','{}',NULL)",
    ],
    'case_receipts without local_receipt_sequence': [
      'DROP TRIGGER append_local_receipt_seq',
      'DROP TABLE local_receipt_sequence',
    ],
    'without technical meetings and writer builds': ['DROP TABLE technical_meetings', 'DROP TABLE saika_writer_builds'],
    'with every addition': [],
  };
  for (const [name, statements] of Object.entries(olderLedgers))
    await t.test(name, (st) => {
      const dir = testDirectory(st, 'upgrade');
      const config = officeConfig(dir);
      const fresh = join(dir, 'current.sqlite');
      new NodeStore({ ...config, database: fresh }).close();
      const current = readSchema(fresh);
      createVersionOneLedger(config);
      const original = readSchema(config.database);
      const db = new DatabaseSync(config.database);
      try {
        for (const statement of statements) db.exec(statement);
      } finally {
        db.close();
      }
      assert.equal(userVersion(config.database), 1);
      if (statements.length) assert.notDeepEqual(readSchema(config.database), original);
      new NodeStore(config).close();
      assert.deepEqual(readSchema(config.database), current);
      assert.equal(userVersion(config.database), ledgerVersion);
      if (name === 'venue_events without venue_ranges') {
        const ranges = read(config.database, 'SELECT sender, epoch, first_seq, last_seq FROM venue_ranges');
        assert.deepEqual(
          ranges.map((row) => ({ ...row })),
          [{ sender: 'venue', epoch: 'epoch', first_seq: 2, last_seq: 2 }],
        );
      }
    });
});
