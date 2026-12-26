// SPDX-License-Identifier: Apache-2.0
/**
 * The JSON documents stores write are a stored format: an IPC DTO change must not change them unnoticed. Each store
 * writes one fixed document; the raw column text is pinned and the store must read the same value back.
 */
import { afterEach, describe, expect, it } from 'vitest';
import type Database from 'better-sqlite3';

import { SqliteBackupCaptureReadinessSettingsRepository } from '@/main/modules/backup-capture-readiness/infra/SqliteBackupCaptureReadinessSettingsRepository';
import { SqliteEquipmentRegistryRepository } from '@/main/modules/equipment-registry/infra/SqliteEquipmentRegistryRepository';
import { SqliteEstBackupSourceRepository } from '@/main/modules/est-backup-sources/infra/SqliteEstBackupSourceRepository';
import { SqliteEstBackupVerificationRepository } from '@/main/modules/est-backup-verification/infra/SqliteEstBackupVerificationRepository';
import { SqliteEstInspectionStartSettingsRepository } from '@/main/modules/est-championship-inspections/infra/SqliteEstInspectionStartSettingsRepository';
import { SqliteOperationalTemplateRepository } from '@/main/modules/operational-templates/infra/SqliteOperationalTemplateRepository';
import { SqliteOperatorAccessStore } from '@/main/modules/operator-access/infra/SqliteOperatorAccessStore';
import type { EquipmentRegistryEntry, EstBackupSourceDto, EstBackupVerificationRunDto } from '@/shared/ipc/contracts';

import { migratedDatabase, seedChampionship } from '../../../../helpers/database';

const id = (digit: number) =>
  `${String(digit).repeat(8)}-${String(digit).repeat(4)}-4${String(digit).repeat(3)}-8${String(digit).repeat(3)}-${String(digit).repeat(12)}`;
const sha = (character: string) => character.repeat(64);

const databases: Database.Database[] = [];
afterEach(() => databases.splice(0).forEach((database) => database.close()));
function database() {
  const db = migratedDatabase();
  databases.push(db);
  return db;
}
const column = (db: Database.Database, sql: string) => db.prepare(sql).pluck().all() as string[];

describe('stored JSON documents', () => {
  it('keeps each store document byte for byte', async () => {
    const pinned: Record<string, string[]> = {};

    {
      const db = database();
      const source: EstBackupSourceDto = {
        id: id(1),
        eventId: id(2),
        fileName: 'backup.csv',
        sourceName: 'EST printout',
        sourceReference: 'CSV; 42 bytes',
        sizeBytes: 42,
        sha256: sha('a'),
        recordsSha256: sha('b'),
        format: 'CSV',
        content: 'key,total\n1,104.5\n',
        records: [{ key: '1', totalScore: 104.5 }],
        recordCount: 1,
        importedAt: '2026-12-15T08:00:00.000Z',
      };
      const store = new SqliteEstBackupSourceRepository(db);
      store.append(source);
      expect(store.find(source.id)).toEqual(source);
      pinned.est_backup_sources = column(db, 'SELECT payload_json FROM est_backup_sources');
    }

    {
      const db = database();
      const run: EstBackupVerificationRunDto = {
        id: id(3),
        eventId: id(2),
        resultScope: 'QUALIFICATION',
        resultKind: 'INDIVIDUAL',
        keyType: 'START_NUMBER',
        sourceName: 'EST printout',
        sourceReference: null,
        items: [
          {
            key: '1',
            name: 'Athlete',
            officialRank: 1,
            backupRank: 1,
            officialTotalScore: 104.5,
            backupTotalScore: 104.5,
            status: 'MATCH',
            interventionCount: 0,
          },
        ],
        snapshotRevision: sha('c'),
        interventionReviewStatement: null,
        verified: true,
        officialName: 'Records official',
        verifiedAt: '2026-12-15T08:05:00.000Z',
      };
      const store = new SqliteEstBackupVerificationRepository(db);
      store.append(run, [{ key: '1', totalScore: 104.5 }]);
      expect(store.findByEvent(run.eventId)).toEqual([run]);
      pinned.est_backup_verification_runs = column(
        db,
        "SELECT records_json || ' ' || comparison_json FROM est_backup_verification_runs",
      );
    }

    {
      const db = database();
      const entry: EquipmentRegistryEntry = {
        kind: 'CALIBRATION',
        id: id(4),
        championshipId: id(5),
        officialName: 'Equipment official',
        statement: 'Calibrated before the event',
        recordedAt: '2026-12-15T07:00:00.000Z',
        testingDate: '2026-12-15',
        instrument: 'Gauge 1',
        reference: 'CAL-1',
      };
      seedChampionship(db, { id: entry.championshipId, name: 'Meet', date: '2026-12-15', venue: 'Range' });
      const store = new SqliteEquipmentRegistryRepository(db);
      store.append(entry, 0);
      expect(store.list(entry.championshipId)).toEqual([entry]);
      pinned.equipment_registry_entries = column(db, 'SELECT payload_json FROM equipment_registry_entries');
    }

    {
      const db = database();
      const template = {
        id: id(6),
        name: 'External range',
        description: '',
        modes: { relay: 'REQUIRED' as const, clock: 'ADVISORY' as const },
        revision: 1,
        updatedAt: '2026-12-15T06:00:00.000Z',
      };
      const store = new SqliteOperationalTemplateRepository(db);
      store.save(template, 0);
      expect(store.list()).toEqual([template]);
      pinned.operational_setting_templates = column(db, 'SELECT modes_json FROM operational_setting_templates');
    }

    {
      const db = database();
      const settings = {
        competitionId: id(7),
        eventId: null,
        mode: 'REQUIRED' as const,
        maximumAgeMilliseconds: 60_000,
      };
      const store = new SqliteBackupCaptureReadinessSettingsRepository(db);
      store.save(settings);
      expect(store.find(settings.competitionId)).toEqual(settings);
      pinned.backup_capture_readiness_settings = column(
        db,
        'SELECT settings_json FROM backup_capture_readiness_settings',
      );
    }

    {
      const db = database();
      const settings = { competitionId: id(8), mode: 'REQUIRED' as const };
      const store = new SqliteEstInspectionStartSettingsRepository(db);
      store.save(settings as never);
      expect(store.find(settings.competitionId)).toEqual(settings);
      pinned.est_inspection_start_settings = column(db, 'SELECT settings_json FROM est_inspection_start_settings');
    }

    {
      const db = database();
      const account = {
        id: id(9),
        name: 'Administrator',
        permissions: ['ADMIN' as const],
        officialRoles: [],
        disabled: false,
        salt: 'salt',
        passwordHash: 'hash',
      };
      const audit = {
        id: id(1),
        actorId: account.id,
        actorName: account.name,
        operation: 'mqtt.startMatch',
        outcome: 'ACCEPTED' as const,
        recordedAt: '2026-12-15T05:00:00.000Z',
      };
      const store = new SqliteOperatorAccessStore(db);
      store.saveAccount(account);
      store.appendAudit(audit);
      expect(store.accounts()).toEqual([account]);
      expect(store.audit()).toEqual([audit]);
      pinned.operator_accounts = column(db, 'SELECT payload_json FROM operator_accounts');
      pinned.operator_access_audit = column(db, 'SELECT payload_json FROM operator_access_audit');
    }

    // A change here changes a stored format: review it, add a migration if old rows need one, then run `vitest -u`.
    const lines = Object.entries(pinned).flatMap(([table, rows]) => rows.map((row) => `${table} ${row}`));
    await expect(`${lines.join('\n')}\n`).toMatchFileSnapshot('./stored-documents.txt');
  });
});
