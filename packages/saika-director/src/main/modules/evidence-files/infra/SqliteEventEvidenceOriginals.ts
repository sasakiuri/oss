// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';

import { verifyEvidenceFileContent } from '@/main/infrastructure/database/EvidenceFileContents';

import type { EventEvidenceOriginal, IEventEvidenceOriginals } from '../domain/EventEvidenceOriginals';

const columns = `f.id AS fileId, e.case_id AS caseId, f.snapshot_json ->> '$.fileName' AS fileName,
  f.snapshot_json ->> '$.sha256' AS sha256, f.snapshot_json ->> '$.sizeBytes' AS sizeBytes`;
// The file's custody snapshot must name the evidence it is attached to, and match that evidence's recorded hash.
const custodyMatches = `f.snapshot_json ->> '$.caseId' = e.case_id AND f.snapshot_json ->> '$.evidenceId' = e.id
  AND (e.content_hash_sha256 IS NULL OR e.content_hash_sha256 = f.snapshot_json ->> '$.sha256')`;
const eventOriginals = `FROM evidence_files f
  JOIN target_examination_evidence e ON e.id = f.evidence_id
  JOIN target_examination_scope_links s ON s.case_id = e.case_id AND s.scope_type = 'EVENT'
  WHERE s.scope_id = ? AND ${custodyMatches}`;

export class SqliteEventEvidenceOriginals implements IEventEvidenceOriginals {
  constructor(private readonly db: Database.Database) {}

  list(eventId: string): EventEvidenceOriginal[] {
    return this.db
      .prepare(`SELECT ${columns} ${eventOriginals} ORDER BY fileName, f.id`)
      .all(eventId) as EventEvidenceOriginal[];
  }

  find(eventId: string, fileId: string): EventEvidenceOriginal | undefined {
    return this.db.prepare(`SELECT ${columns} ${eventOriginals} AND f.id = ?`).get(eventId, fileId) as
      EventEvidenceOriginal | undefined;
  }

  findInCase(caseId: string, sha256: string): EventEvidenceOriginal | undefined {
    return this.db
      .prepare(
        `SELECT ${columns} FROM target_examination_evidence e JOIN evidence_files f ON f.evidence_id = e.id
        WHERE e.case_id = ? AND f.snapshot_json ->> '$.sha256' = ? AND ${custodyMatches} LIMIT 1`,
      )
      .get(caseId, sha256) as EventEvidenceOriginal | undefined;
  }

  content(original: EventEvidenceOriginal): Buffer | null {
    const stored = this.db
      .prepare('SELECT content FROM evidence_file_contents WHERE sha256 = ?')
      .get(original.sha256) as { content: Buffer } | undefined;
    if (!stored) return null;
    verifyEvidenceFileContent(stored.content, original.sha256, original.sizeBytes);
    return stored.content;
  }
}
