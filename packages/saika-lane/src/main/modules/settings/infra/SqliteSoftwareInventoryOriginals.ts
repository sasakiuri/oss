// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import type { ISoftwareInventoryOriginals } from '../application/SoftwareInventoryReviews';

/** Keeps each reviewed inventory once, under the SHA-256 of its UTF-8 bytes. */
export class SqliteSoftwareInventoryOriginals implements ISoftwareInventoryOriginals {
  private readonly insert: Database.Statement<[sha256: string, original: Buffer, filedAt: string]>;
  private readonly select: Database.Statement<[string], { original: Buffer }>;

  constructor(database: Database.Database) {
    this.insert = database.prepare(
      'INSERT OR IGNORE INTO software_inventory_originals (sha256, original, filed_at) VALUES (?, ?, ?)',
    );
    this.select = database.prepare('SELECT original FROM software_inventory_originals WHERE sha256 = ?');
  }

  file(sha256: string, original: string): void {
    this.insert.run(sha256, Buffer.from(original, 'utf8'), new Date().toISOString());
  }

  find(sha256: string): string | null {
    const row = this.select.get(sha256);
    return row ? row.original.toString('utf8') : null;
  }
}
