import { prepareSqliteFiles } from '@sasakiuri/saika-platform/sqlite-files';
import Database from 'better-sqlite3';
import { MigrationRunner } from './migrations/MigrationRunner';
import { allMigrations } from './migrations';

export class DatabaseManager {
  private db: Database.Database;

  constructor(dbPath: string) {
    prepareSqliteFiles(dbPath);
    this.db = new Database(dbPath);
    try {
      this.db.pragma('trusted_schema = OFF');
      this.db.pragma('journal_mode = WAL');
      this.db.pragma('foreign_keys = ON');
      new MigrationRunner(this.db).run(allMigrations);
    } catch (error) {
      this.db.close();
      throw error;
    }
  }

  getDatabase(): Database.Database {
    return this.db;
  }

  close(): void {
    this.db.close();
  }
}
