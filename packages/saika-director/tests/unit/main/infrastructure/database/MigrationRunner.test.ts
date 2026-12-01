import Database from 'better-sqlite3';
import { describe, it, expect, vi } from 'vitest';

import { allMigrations } from '@/main/infrastructure/database/migrations';
import type { Migration } from '@/main/infrastructure/database/migrations/Migration';
import { MigrationRunner } from '@/main/infrastructure/database/migrations/MigrationRunner';

describe('MigrationRunner', () => {
  describe('allMigrations', () => {
    it('should have migrations sorted by version', () => {
      const sorted = [...allMigrations].sort((a, b) => a.version - b.version);
      expect(allMigrations.map((m) => m.version)).toEqual(sorted.map((m) => m.version));
    });

    it('should have unique version numbers', () => {
      const versions = allMigrations.map((m) => m.version);
      expect(new Set(versions).size).toBe(versions.length);
    });

    it('should have non-empty names', () => {
      for (const migration of allMigrations) {
        expect(migration.name).toBeTruthy();
      }
    });
  });

  describe('MigrationRunner class', () => {
    it('rolls back the legacy reset when a replacement migration fails', () => {
      const db = new Database(':memory:');
      try {
        const runner = new MigrationRunner(db);
        runner.getCurrentVersion();
        db.exec(
          "INSERT INTO schema_meta VALUES ('version','2'); CREATE TABLE tournaments(name TEXT); INSERT INTO tournaments VALUES ('Old register')",
        );
        const failure = new Error('replacement migration failed');
        expect(() =>
          runner.run([
            {
              version: 3,
              name: 'replacement_schema',
              up() {
                throw failure;
              },
            },
          ]),
        ).toThrow(failure);
        expect(runner.getCurrentVersion()).toBe(2);
        expect(db.prepare('SELECT name FROM tournaments').pluck().get()).toBe('Old register');
      } finally {
        db.close();
      }
    });

    it.each([
      { otherVersion: 4, expectedError: undefined },
      {
        otherVersion: 5,
        expectedError: new Error('Database schema version 5 is newer than the latest supported version 4'),
      },
    ])(
      'rechecks the schema under the write lock if another opener has reached version $otherVersion',
      ({ otherVersion, expectedError }) => {
        const db = new Database(':memory:');
        try {
          const runner = new MigrationRunner(db);
          const currentVersion = runner.getCurrentVersion.bind(runner);
          currentVersion();
          db.prepare("INSERT INTO schema_meta VALUES ('version', ?)").run(String(otherVersion));
          const versions = vi
            .spyOn(runner, 'getCurrentVersion')
            .mockReturnValueOnce(3)
            .mockImplementation(() => {
              expect(db.inTransaction).toBe(true);
              return currentVersion();
            });
          const migration = { version: 4, name: 'already_applied', up: vi.fn() };
          let failure: unknown;
          try {
            runner.run([migration]);
          } catch (error) {
            failure = error;
          }
          expect(failure).toEqual(expectedError);
          expect(versions).toHaveBeenCalledTimes(2);
          expect(migration.up).not.toHaveBeenCalled();
          expect(currentVersion()).toBe(otherVersion);
        } finally {
          db.close();
        }
      },
    );

    it('rejects malformed schema version metadata', () => {
      const db = {
        exec: vi.fn(),
        prepare: vi.fn(() => ({ get: () => ({ value: '6-corrupt' }) })),
      } as unknown as Database.Database;

      expect(() => new MigrationRunner(db).getCurrentVersion()).toThrow('Invalid database schema version');
    });

    it('rejects a database created by a newer schema version', () => {
      const db = {
        exec: vi.fn(),
        prepare: vi.fn(() => ({ get: () => ({ value: '8' }) })),
        transaction: vi.fn(),
      } as unknown as Database.Database;
      const migration: Migration = {
        version: 7,
        name: 'latest_supported_schema',
        up: vi.fn(),
      };

      expect(() => new MigrationRunner(db).run([migration])).toThrow('newer than the latest supported version 7');
      expect(db.transaction).not.toHaveBeenCalled();
    });
  });
});
