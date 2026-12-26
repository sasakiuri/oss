// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { DatabaseSync } from 'node:sqlite';

import { ledgerIdentity } from '../../src/ledger/migrations/001-ledger-identity.mjs';
import { moduleTables } from '../../src/ledger/migrations/002-module-tables.mjs';

// Version 1 stores created tables on demand. The published second migration captures
// their final definitions, including upgrades conditional on these two venue tables.
// SQLite preserves the indentation in the schema recorded by an archive.
const venueTables = `
      CREATE TABLE IF NOT EXISTS venue_events (
        sender TEXT NOT NULL, epoch TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0), case_id TEXT NOT NULL,
        revision TEXT NOT NULL, digest TEXT NOT NULL, record TEXT NOT NULL, source_frame BLOB,
        PRIMARY KEY(sender,epoch,seq), UNIQUE(sender,epoch,case_id,revision)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_transport_status (
        node TEXT NOT NULL, epoch TEXT NOT NULL, state TEXT NOT NULL, changed_at TEXT NOT NULL,
        destinations TEXT NOT NULL, through_at_connect INTEGER, last_shutdown TEXT, PRIMARY KEY(node,epoch)
      ) STRICT;
`;

export function createVersionOneLedger({ database, workspaceId, meetId, venueSync = undefined }) {
  const db = new DatabaseSync(database);
  try {
    ledgerIdentity.up(db);
    db.prepare('INSERT INTO installation VALUES (1, ?, ?)').run(workspaceId, meetId);
    if (venueSync) db.exec(venueTables);
    moduleTables.up(db);
    db.exec('PRAGMA application_id=0x53414b4e; PRAGMA user_version=1');
  } finally {
    db.close();
  }
}
