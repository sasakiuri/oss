// SPDX-License-Identifier: Apache-2.0
import type Database from 'better-sqlite3';

import { verifyEvidenceFileContent } from '@/main/infrastructure/database/EvidenceFileContents';

import type { EventEvidenceOriginal, IEventEvidenceOriginals } from '../domain/EventEvidenceOriginals';

import type { ITargetEvidenceReferences } from '@/main/modules/target-examinations';

// Bind the complete reference list once. Originals without a recorded digest still require both custody IDs.
const originals = `SELECT f.id AS fileId, ref.value ->> '$.caseId' AS caseId, f.snapshot_json ->> '$.fileName' AS fileName,
  f.snapshot_json ->> '$.sha256' AS sha256, f.snapshot_json ->> '$.sizeBytes' AS sizeBytes
  FROM json_each(?) ref JOIN evidence_files f ON f.evidence_id=ref.value ->> '$.evidenceId'
  WHERE f.snapshot_json ->> '$.caseId'=ref.value ->> '$.caseId'
    AND f.snapshot_json ->> '$.evidenceId'=f.evidence_id
    AND (ref.value ->> '$.sha256' IS NULL OR ref.value ->> '$.sha256'=f.snapshot_json ->> '$.sha256')`;

export class SqliteEventEvidenceOriginals implements IEventEvidenceOriginals {
  constructor(
    private readonly db: Database.Database,
    private readonly references: ITargetEvidenceReferences,
  ) {}

  list(eventId: string): EventEvidenceOriginal[] {
    return this.db.transaction(
      () =>
        this.db
          .prepare(`${originals} ORDER BY fileName, f.id`)
          .all(JSON.stringify(this.references.forEvent(eventId))) as EventEvidenceOriginal[],
    )();
  }

  find(eventId: string, fileId: string): EventEvidenceOriginal | undefined {
    return this.db.transaction(
      () =>
        this.db.prepare(`${originals} AND f.id=?`).get(JSON.stringify(this.references.forEvent(eventId)), fileId) as
          EventEvidenceOriginal | undefined,
    )();
  }

  findInCase(caseId: string, sha256: string): EventEvidenceOriginal | undefined {
    return this.db.transaction(
      () =>
        this.db
          .prepare(
            `${originals} AND f.snapshot_json ->> '$.sha256'=?
     ORDER BY ref.key,f.rowid LIMIT 1`,
          )
          .get(JSON.stringify(this.references.forCase(caseId)), sha256) as EventEvidenceOriginal | undefined,
    )();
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
