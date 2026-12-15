// SPDX-License-Identifier: MIT
import type Database from 'better-sqlite3';
import { z } from 'zod';

import { verifyEvidenceFileContent } from '@/main/infrastructure/database/EvidenceFileContents';
import type { Event } from '@/main/modules/championship';
import type { ProfileReviewResult } from '../application/PublicationReviewPolicyService';
import type { ResultScope } from '@/shared/ipc/contracts';

const text = z.string().trim().min(1);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const finding = z.object({ outcome: z.literal('VERIFIED'), originalSha256: digest });
const reviewDocument = z.object({
  format: z.literal('saika-profile-publication-review-v1'),
  purpose: z.literal('RESULT_PUBLICATION'),
  championshipId: z.string().uuid(),
  eventId: z.string().uuid(),
  resultScope: z.enum(['QUALIFICATION', 'FINAL']),
  eventCode: text,
  directorVersion: text,
  rulePackFingerprint: digest,
  issuingAuthority: text,
  decisionReference: text,
  decisionOriginalSha256: digest,
  examinedAt: z.iso.datetime({ offset: true }),
  equipmentModel: text,
  equipmentRevision: text,
  inputDefinition: text,
  findings: z.object({ softwareEdition: finding, eventRules: finding, equipment: finding, inputPrecision: finding }),
});

type Original = { sha256: string; sizeBytes: number; content: Buffer | null };

// The file's custody snapshot must name the evidence it is attached to, and match that evidence's recorded hash.
const custodyMatches = `f.snapshot_json ->> '$.caseId' = e.case_id AND f.snapshot_json ->> '$.evidenceId' = e.id
      AND (e.content_hash_sha256 IS NULL OR e.content_hash_sha256 = f.snapshot_json ->> '$.sha256')`;

function matchesCustody(original: Original | undefined): original is Original & { content: Buffer } {
  if (!original?.content) return false;
  try {
    verifyEvidenceFileContent(original.content, original.sha256, original.sizeBytes);
    return true;
  } catch {
    return false;
  }
}

/** Reads a filed jurisdictional decision and its supporting originals for post-event publication. */
export class SqliteProfilePublicationReview {
  constructor(
    private readonly db: Database.Database,
    private readonly version: string,
  ) {}

  inspect(event: Event, scope: ResultScope, fileId: string): ProfileReviewResult {
    const file = this.db
      .prepare(
        `
      SELECT e.case_id AS caseId, f.snapshot_json ->> '$.sha256' AS sha256,
        f.snapshot_json ->> '$.sizeBytes' AS sizeBytes, c.content
      FROM evidence_files f JOIN target_examination_evidence e ON f.evidence_id=e.id
      JOIN target_examination_scope_links s ON s.case_id=e.case_id AND s.scope_type='EVENT' AND s.scope_id=?
      LEFT JOIN evidence_file_contents c ON c.sha256=f.snapshot_json ->> '$.sha256'
      WHERE f.id=? AND ${custodyMatches}`,
      )
      .get(event.id.value, fileId) as (Original & { caseId: string }) | undefined;
    if (!file || !matchesCustody(file))
      return { issue: 'The profile review file is missing from this event or differs from its custody record.' };
    const closure = this.db
      .prepare(
        `
      SELECT id,entry_type AS kind FROM target_examination_entries
      WHERE case_id=? AND entry_type IN ('CLOSED','REOPENED','VOID') ORDER BY rowid DESC LIMIT 1`,
      )
      .get(file.caseId) as { id: string; kind: string } | undefined;
    if (closure?.kind !== 'CLOSED') return { issue: 'The profile review case must be closed.' };
    let document: unknown;
    try {
      document = JSON.parse(file.content.toString('utf8'));
    } catch {
      return { issue: 'The profile review file is not a JSON document.' };
    }
    const parsed = reviewDocument.safeParse(document);
    if (!parsed.success)
      return {
        issue:
          'The external decision must identify the equipment and confirm the software edition, event rules, equipment and input precision.',
      };
    const report = parsed.data;
    if (
      report.championshipId !== event.championshipId.value ||
      report.eventId !== event.id.value ||
      report.resultScope !== scope ||
      report.eventCode !== event.eventType.value ||
      report.directorVersion !== this.version ||
      report.rulePackFingerprint !== event.rulePackIdentity?.fingerprint.value
    )
      return { issue: 'The decision covers another event, result scope, software edition or Rule Pack.' };

    const source = this.db.prepare(`
      SELECT f.snapshot_json ->> '$.sha256' AS sha256,f.snapshot_json ->> '$.sizeBytes' AS sizeBytes,c.content
      FROM target_examination_evidence e JOIN evidence_files f ON f.evidence_id=e.id
      LEFT JOIN evidence_file_contents c ON c.sha256=f.snapshot_json ->> '$.sha256'
      WHERE e.case_id=? AND f.snapshot_json ->> '$.sha256'=? AND ${custodyMatches} LIMIT 1`);
    const originals = new Set([
      report.decisionOriginalSha256,
      ...Object.values(report.findings).map((x) => x.originalSha256),
    ]);
    for (const sha256 of originals) {
      if (sha256 === file.sha256 || !matchesCustody(source.get(file.caseId, sha256) as Original | undefined))
        return {
          issue:
            'An original cited by the external decision is absent from its case or differs from its recorded SHA-256.',
        };
    }
    return { closureId: closure.id };
  }
}
