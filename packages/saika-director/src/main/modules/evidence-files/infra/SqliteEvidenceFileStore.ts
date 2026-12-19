import { createHash } from 'node:crypto';

import type Database from 'better-sqlite3';

import {
  DEFAULT_EVIDENCE_FILE_LIMIT,
  verifyEvidenceFileContent,
} from '@/main/infrastructure/database/EvidenceFileContents';

import type { IEvidenceFileStore, StoredOriginal } from '../domain/EvidenceFile';

/** Original bytes share the database snapshot and restore transaction with their custody records. */
export class SqliteEvidenceFileStore implements IEvidenceFileStore {
  constructor(
    private readonly database: Database.Database,
    private readonly maximumBytes = DEFAULT_EVIDENCE_FILE_LIMIT,
  ) {}

  async put<T extends StoredOriginal>(bytes: Uint8Array, record: (original: StoredOriginal) => T): Promise<T> {
    if (bytes.byteLength > this.maximumBytes) throw new Error(`Evidence file exceeds ${this.maximumBytes} bytes`);
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    return this.database
      .transaction(() => {
        this.database
          .prepare('INSERT OR IGNORE INTO evidence_file_contents (sha256, content) VALUES (?, ?)')
          .run(sha256, Buffer.from(bytes));
        this.read(sha256, bytes.byteLength);
        return record({ sha256, sizeBytes: bytes.byteLength });
      })
      .immediate();
  }

  async readVerified(sha256: string, sizeBytes: number): Promise<Uint8Array> {
    return this.read(sha256, sizeBytes);
  }

  private read(sha256: string, sizeBytes: number): Uint8Array {
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid evidence content key');
    if (!Number.isSafeInteger(sizeBytes) || sizeBytes < 0 || sizeBytes > this.maximumBytes) {
      throw new Error('Invalid evidence file size');
    }
    const row = this.database.prepare('SELECT content FROM evidence_file_contents WHERE sha256 = ?').get(sha256) as
      { content: Buffer } | undefined;
    if (!row || !Buffer.isBuffer(row.content)) throw new Error(`Evidence original is missing: ${sha256}`);
    verifyEvidenceFileContent(row.content, sha256, sizeBytes);
    return row.content;
  }
}
