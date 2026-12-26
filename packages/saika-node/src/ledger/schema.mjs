// SPDX-License-Identifier: Apache-2.0
// @ts-check
// The ledger format: the migrations that bring a ledger to the current version, and the optional sections a
// ledger gains when it first uses a feature. tests/ledger-schema.test.mjs pins the resulting schema and
// tests/ledger-migrations.test.mjs the published migrations (README, "Ledger schema").
import { writeTransaction } from './ledger-transaction.mjs';
import { ledgerIdentity } from './migrations/001-ledger-identity.mjs';
import { moduleTables } from './migrations/002-module-tables.mjs';

/**
 * The migrations in version order, consecutive from 1. Each brings a ledger from the previous version to its own.
 * @type {{ version: number, name: string, up: (db: import('node:sqlite').DatabaseSync) => void }[]}
 */
export const migrations = [ledgerIdentity, moduleTables];

/** The version this Node writes. It opens ledgers of earlier versions and refuses later ones. */
export const ledgerVersion = migrations.length;

/**
 * Applies the pending migrations and records the new version in the open write transaction, or in a new one.
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function migrateLedger(db) {
  writeTransaction(db, () => {
    const version = Number(db.prepare('PRAGMA user_version').get().user_version);
    if (version > ledgerVersion) throw new Error('Unknown Saika Node ledger format or version');
    for (const migration of migrations.slice(version)) {
      migration.up(db);
      db.exec(`PRAGMA user_version=${migration.version}`);
    }
  });
}

// Tables of a feature that only some ledgers use, created when the feature first needs them. A migration that
// changes one of these tables applies only where the table exists, and the section's statement changes with it.
const sections = {
  // The Node and epoch that own the procedure records, once the configuration names them.
  'procedure-owner': `CREATE TABLE IF NOT EXISTS procedure_owner (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), node TEXT NOT NULL, epoch TEXT NOT NULL
  ) STRICT;`,
  // The HTTPS service profiles and keys an ACTIVE Node has served with.
  'service-identities': `CREATE TABLE IF NOT EXISTS saika_active_service_identities (
      profile_id TEXT NOT NULL, key_sha256 TEXT NOT NULL, PRIMARY KEY(profile_id,key_sha256)
    ) STRICT`,
  // The exhibition score clock, once configured.
  'exhibition-clock': `CREATE TABLE IF NOT EXISTS exhibition_clock_sheet(single INTEGER PRIMARY KEY CHECK(single=1), workspace TEXT NOT NULL,
      meet TEXT NOT NULL, owner TEXT NOT NULL, epoch TEXT NOT NULL, config TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS exhibition_attempt_clocks(attempt TEXT PRIMARY KEY, person TEXT NOT NULL UNIQUE, revision INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS exhibition_clock_credits(effect TEXT PRIMARY KEY, receipt TEXT UNIQUE NOT NULL, decision TEXT NOT NULL,
      attempt TEXT NOT NULL REFERENCES exhibition_attempt_clocks(attempt), application TEXT NOT NULL, accounting TEXT NOT NULL) STRICT;`,
  // The venue exchange, once configured.
  'venue-exchange': `
      CREATE TABLE IF NOT EXISTS venue_identities (
        node TEXT NOT NULL, epoch TEXT NOT NULL, is_local INTEGER NOT NULL, active INTEGER NOT NULL, fingerprint TEXT NOT NULL,
        PRIMARY KEY(node,epoch)
      ) STRICT;
      CREATE UNIQUE INDEX IF NOT EXISTS venue_current_epoch ON venue_identities(node) WHERE active=1;
      CREATE TABLE IF NOT EXISTS venue_identity_conflicts (
        node TEXT NOT NULL, epoch TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY(node,epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_notice_heads (
        sender TEXT NOT NULL, epoch TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0),
        digest TEXT NOT NULL, record TEXT NOT NULL, signed_frame BLOB NOT NULL,
        PRIMARY KEY(sender,epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_events (
        sender TEXT NOT NULL, epoch TEXT NOT NULL, seq INTEGER NOT NULL CHECK(seq>0), case_id TEXT NOT NULL,
        revision TEXT NOT NULL, digest TEXT NOT NULL, record TEXT NOT NULL, source_frame BLOB,
        PRIMARY KEY(sender,epoch,seq), UNIQUE(sender,epoch,case_id,revision)
      ) STRICT;
      CREATE TRIGGER IF NOT EXISTS preserve_venue_event_update BEFORE UPDATE ON venue_events
        BEGIN SELECT RAISE(ABORT,'Immutable venue event'); END;
      CREATE TRIGGER IF NOT EXISTS preserve_venue_event_delete BEFORE DELETE ON venue_events
        BEGIN SELECT RAISE(ABORT,'Immutable venue event'); END;
      CREATE TABLE IF NOT EXISTS venue_receipts (
        sender TEXT NOT NULL, source_epoch TEXT NOT NULL, receiver TEXT NOT NULL, receiver_epoch TEXT NOT NULL,
        through_seq INTEGER NOT NULL, revision INTEGER NOT NULL, receipt TEXT NOT NULL, receipt_frame BLOB NOT NULL, PRIMARY KEY(sender,source_epoch,receiver,receiver_epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_recovery_prefixes (
        sender TEXT NOT NULL, source_epoch TEXT NOT NULL, receiver TEXT NOT NULL, receiver_epoch TEXT NOT NULL,
        through_seq INTEGER NOT NULL CHECK(through_seq>0), statement TEXT NOT NULL,
        PRIMARY KEY(sender,source_epoch,receiver,receiver_epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_holds (
        sender TEXT NOT NULL, source_epoch TEXT NOT NULL, receiver TEXT NOT NULL, receiver_epoch TEXT NOT NULL,
        reason TEXT NOT NULL, recorded_at TEXT NOT NULL, PRIMARY KEY(sender,source_epoch,receiver,receiver_epoch)
      ) STRICT;
      CREATE TABLE IF NOT EXISTS venue_transport_status (
        node TEXT NOT NULL, epoch TEXT NOT NULL, state TEXT NOT NULL, changed_at TEXT NOT NULL,
        destinations TEXT NOT NULL, through_at_connect INTEGER, last_shutdown TEXT, PRIMARY KEY(node,epoch)
      ) STRICT;
    CREATE TABLE IF NOT EXISTS venue_ranges (
      sender TEXT NOT NULL, epoch TEXT NOT NULL, first_seq INTEGER NOT NULL CHECK(first_seq>0),
      last_seq INTEGER NOT NULL CHECK(last_seq>=first_seq), PRIMARY KEY(sender,epoch,first_seq)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS venue_range_ends ON venue_ranges(sender,epoch,last_seq);
    CREATE TRIGGER IF NOT EXISTS extend_venue_ranges AFTER INSERT ON venue_events BEGIN
      INSERT INTO venue_ranges(sender,epoch,first_seq,last_seq) VALUES(
        NEW.sender,NEW.epoch,
        COALESCE((SELECT first_seq FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND last_seq=NEW.seq-1),NEW.seq),
        COALESCE((SELECT last_seq FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND first_seq=NEW.seq+1),NEW.seq)
      ) ON CONFLICT(sender,epoch,first_seq) DO UPDATE SET last_seq=excluded.last_seq;
      DELETE FROM venue_ranges WHERE sender=NEW.sender AND epoch=NEW.epoch AND first_seq=NEW.seq+1;
    END;`,
  // The pinned witness key of the venue authority fence.
  'venue-authority-witness': `CREATE TABLE IF NOT EXISTS venue_authority_witness (node TEXT PRIMARY KEY, spki TEXT NOT NULL) STRICT`,
  // A personal ledger's profile, captures, history and deliveries.
  'personal-cell': `CREATE TABLE IF NOT EXISTS solo_profile (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), identity TEXT NOT NULL CHECK(json_valid(identity))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS solo_capture (
    seq INTEGER PRIMARY KEY CHECK(seq>0), event TEXT UNIQUE NOT NULL, digest TEXT NOT NULL, original BLOB NOT NULL,
    record TEXT NOT NULL CHECK(json_valid(record))
  ) STRICT;
  CREATE TABLE IF NOT EXISTS solo_history (
    seq INTEGER PRIMARY KEY REFERENCES solo_capture(seq), person TEXT NOT NULL, attempt TEXT NOT NULL, cell TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS solo_deliveries (
    id TEXT PRIMARY KEY, outcome TEXT NOT NULL, event TEXT, digest TEXT NOT NULL
  ) STRICT;`,
  // A personal ledger's registered source changes.
  'personal-source-changes': `CREATE TABLE IF NOT EXISTS solo_source_changes (
    change_id TEXT PRIMARY KEY, previous TEXT NOT NULL UNIQUE, final_seq TEXT NOT NULL,
    next_segment TEXT UNIQUE NOT NULL, next_binding TEXT UNIQUE NOT NULL,
    instance TEXT NOT NULL, generation TEXT NOT NULL, stream TEXT NOT NULL, offset INTEGER NOT NULL,
    device TEXT NOT NULL CHECK(json_valid(device)), digest TEXT NOT NULL, original BLOB NOT NULL,
    UNIQUE(instance,generation,stream)
  ) STRICT`,
  // A personal ledger's simulator registry claims.
  'simulator-claims': `CREATE TABLE IF NOT EXISTS simulator_claim_events (
      command TEXT PRIMARY KEY, head TEXT NOT NULL, previous TEXT NOT NULL, packet TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS simulator_claim_receipts (delivery TEXT PRIMARY KEY, response TEXT NOT NULL) STRICT;`,
  // A personal ledger's simulator exchange identity.
  'simulator-exchange': `CREATE TABLE IF NOT EXISTS simulator_exchange_identity(singleton INTEGER PRIMARY KEY CHECK(singleton=1), identity TEXT NOT NULL) STRICT`,
  // The spectator clock registration and reports.
  'spectator-clock': `CREATE TABLE IF NOT EXISTS spectator_clock_registration (
      single INTEGER PRIMARY KEY CHECK(single=1), workspace TEXT NOT NULL, meet TEXT NOT NULL, owner TEXT NOT NULL,
      run TEXT NOT NULL, duration INTEGER NOT NULL, observer TEXT NOT NULL, official TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS spectator_clock_reports (
      kind TEXT PRIMARY KEY CHECK(kind IN ('OBSERVED_START','CONFIRMED_FINISH')), instant TEXT NOT NULL,
      digest TEXT UNIQUE NOT NULL, original BLOB NOT NULL
    ) STRICT;
    CREATE VIEW IF NOT EXISTS spectator_clock_reading AS SELECT r.run AS runId,r.workspace AS workspaceId,
      r.meet AS meetId,r.owner AS ownerNodeId,r.duration AS durationSeconds,o.instant AS startedAt,f.instant AS finishedAt
      FROM spectator_clock_registration r LEFT JOIN spectator_clock_reports o ON o.kind='OBSERVED_START'
      LEFT JOIN spectator_clock_reports f ON f.kind='CONFIRMED_FINISH' WHERE r.single=1;`,
  // The spectator clock's observed period.
  'spectator-period': `CREATE TABLE IF NOT EXISTS spectator_clock_period (
    single INTEGER PRIMARY KEY REFERENCES spectator_clock_registration(single),
    step TEXT UNIQUE, explicit_step INTEGER NOT NULL, predecessor TEXT CHECK(json_valid(predecessor))
  ) STRICT`,
  // The rule editions adopted and reviewed by the spectator clock.
  'spectator-editions': `CREATE TABLE IF NOT EXISTS spectator_adopted_edition (
    singleton INTEGER PRIMARY KEY CHECK(singleton=1), metadata TEXT NOT NULL, original BLOB NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS spectator_future_editions (
    digest TEXT PRIMARY KEY, metadata TEXT NOT NULL, original BLOB NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS spectator_edition_reviews (
    digest TEXT PRIMARY KEY REFERENCES spectator_future_editions(digest),review TEXT NOT NULL,report_digest TEXT NOT NULL,original BLOB NOT NULL
  ) STRICT`,
  // The archives a recovery copy was restored from.
  'recovery-hold': `CREATE TABLE IF NOT EXISTS saika_recovery_hold (
        archive_sha256 TEXT NOT NULL, restored_at TEXT NOT NULL, PRIMARY KEY(archive_sha256,restored_at)
      ) STRICT`,
};

/**
 * Creates the tables of an optional section if they do not exist yet.
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {keyof typeof sections} name
 */
export function createLedgerSection(db, name) {
  db.exec(sections[name]);
}
