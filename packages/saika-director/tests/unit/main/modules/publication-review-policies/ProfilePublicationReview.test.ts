import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { Event } from '@/main/modules/championship';
import { SqliteEventEvidenceOriginals } from '@/main/modules/evidence-files/infra/SqliteEventEvidenceOriginals';
import { ProfilePublicationReview } from '@/main/modules/publication-review-policies/application/ProfilePublicationReview';
import { SqliteTargetExaminationRepository } from '@/main/modules/target-examinations/infra/SqliteTargetExaminationRepository';

import { migratedDatabase } from '../../../../helpers/database';

const CHAMPIONSHIP_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const FINGERPRINT = 'f'.repeat(64);
const VERSION = '0.5.0';
const RECORDED_AT = '2026-09-01T00:00:00.000Z';
const event = {
  id: { value: EVENT_ID },
  championshipId: { value: CHAMPIONSHIP_ID },
  eventType: { value: 'NEW_DISCIPLINE' },
  rulePackIdentity: { fingerprint: { value: FINGERPRINT } },
} as unknown as Event;
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

describe('ProfilePublicationReview', () => {
  let db: Database.Database;
  let caseId: string;

  beforeEach(() => {
    db = migratedDatabase();
    caseId = randomUUID();
    db.prepare(
      `INSERT INTO target_examination_cases (id, issue_kind, occurred_at, summary, details, rule_references, opened_by, created_at)
       VALUES (?, 'SIGHTING_COMPLAINT', ?, 'Profile review', 'External decision', 'Local rules', 'RTS', ?)`,
    ).run(caseId, RECORDED_AT, RECORDED_AT);
    db.prepare(
      `INSERT INTO target_examination_scope_links (id, case_id, scope_type, scope_id, linked_by, linked_at)
       VALUES (?, ?, 'EVENT', ?, 'RTS', ?)`,
    ).run(randomUUID(), caseId, EVENT_ID, RECORDED_AT);
    db.prepare(
      `INSERT INTO target_examination_entries (id, case_id, entry_type, statement, official_name, recorded_at)
       VALUES (?, ?, 'CLOSED', 'Reviewed', 'Jury', ?)`,
    ).run(randomUUID(), caseId, RECORDED_AT);
  });
  afterEach(() => db.close());

  /** Files bytes as evidence of a case; the file snapshot may name another case or evidence. */
  function attach(
    bytes: Buffer,
    options: {
      caseId?: string;
      snapshotCaseId?: string;
      snapshotEvidenceId?: string;
      contentHash?: string | null;
      evidenceId?: string;
      fileName?: string;
    } = {},
  ): string {
    const evidenceId = options.evidenceId ?? randomUUID();
    const fileId = randomUUID();
    const digest = sha256(bytes);
    db.prepare(
      `INSERT INTO target_examination_evidence (id, case_id, evidence_type, description, content_hash_sha256, collected_by, collected_at, recorded_at)
       VALUES (?, ?, 'OTHER', 'Original', ?, 'RTS', ?, ?)`,
    ).run(
      evidenceId,
      options.caseId ?? caseId,
      options.contentHash === undefined ? digest : options.contentHash,
      RECORDED_AT,
      RECORDED_AT,
    );
    db.prepare('INSERT OR IGNORE INTO evidence_file_contents (sha256, content) VALUES (?, ?)').run(digest, bytes);
    db.prepare('INSERT INTO evidence_files (id, evidence_id, snapshot_json) VALUES (?, ?, ?)').run(
      fileId,
      evidenceId,
      JSON.stringify({
        id: fileId,
        caseId: options.snapshotCaseId ?? options.caseId ?? caseId,
        evidenceId: options.snapshotEvidenceId ?? evidenceId,
        fileName: options.fileName ?? 'original.json',
        sha256: digest,
        sizeBytes: bytes.byteLength,
      }),
    );
    return fileId;
  }

  function reviewDocument(originalSha256: string) {
    const finding = { outcome: 'VERIFIED', originalSha256 };
    return Buffer.from(
      JSON.stringify({
        format: 'saika-profile-publication-review-v1',
        purpose: 'RESULT_PUBLICATION',
        championshipId: CHAMPIONSHIP_ID,
        eventId: EVENT_ID,
        resultScope: 'QUALIFICATION',
        eventCode: 'NEW_DISCIPLINE',
        directorVersion: VERSION,
        rulePackFingerprint: FINGERPRINT,
        issuingAuthority: 'Federation',
        decisionReference: 'Decision 7',
        decisionOriginalSha256: originalSha256,
        examinedAt: RECORDED_AT,
        equipmentModel: 'Target',
        equipmentRevision: '2',
        inputDefinition: 'Decimal',
        findings: { softwareEdition: finding, eventRules: finding, equipment: finding, inputPrecision: finding },
      }),
    );
  }

  const review = () =>
    new ProfilePublicationReview(
      new SqliteEventEvidenceOriginals(db, new SqliteTargetExaminationRepository(db)),
      new SqliteTargetExaminationRepository(db),
      VERSION,
    );

  it('lists matching custody files in name and ID order and selects the first case evidence with that digest', () => {
    const original = Buffer.from('target log');
    const later = attach(original, { evidenceId: 'evidence-b', fileName: 'a.log' });
    const first = attach(original, { evidenceId: 'evidence-a', fileName: 'z.log', contentHash: null });
    const sameName = attach(original, { evidenceId: 'evidence-c', fileName: 'a.log' });
    const mismatch = attach(original, { contentHash: 'e'.repeat(64) });
    attach(original, { snapshotCaseId: randomUUID() });
    attach(original, { snapshotEvidenceId: randomUUID() });
    const originals = new SqliteEventEvidenceOriginals(db, new SqliteTargetExaminationRepository(db));
    const listed = originals.list(EVENT_ID);
    expect(listed.map((file) => file.fileId)).toEqual([...[later, sameName].sort(), first]);
    expect(originals.find(EVENT_ID, first)).toEqual(listed[2]);
    expect(originals.find(EVENT_ID, mismatch)).toBeUndefined();
    expect(originals.findInCase(caseId, sha256(original))).toEqual(listed[2]);
    expect(originals.findInCase(randomUUID(), sha256(original))).toBeUndefined();
    expect(originals.list(randomUUID())).toEqual([]);
    expect(originals.find(randomUUID(), first)).toBeUndefined();
  });

  it('accepts a closed review whose file and cited original match their custody records', () => {
    const original = Buffer.from('signed decision');
    attach(original);
    const fileId = attach(reviewDocument(sha256(original)));
    expect(review().inspect(event, 'QUALIFICATION', fileId)).toEqual({ closureId: expect.any(String) });
  });

  it.each([
    ['names another case', { snapshotCaseId: randomUUID() }],
    ['names other evidence', { snapshotEvidenceId: randomUUID() }],
    ['differs from the evidence content hash', { contentHash: 'e'.repeat(64) }],
  ] as const)('refuses a review file whose custody snapshot %s', (_, custody) => {
    const original = Buffer.from('signed decision');
    attach(original);
    const fileId = attach(reviewDocument(sha256(original)), custody);
    expect(review().inspect(event, 'QUALIFICATION', fileId)).toEqual({
      issue: 'The profile review file is missing from this event or differs from its custody record.',
    });
  });

  it.each([
    ['names another case', { snapshotCaseId: randomUUID() }],
    ['names other evidence', { snapshotEvidenceId: randomUUID() }],
    ['differs from the evidence content hash', { contentHash: 'e'.repeat(64) }],
  ] as const)('refuses a cited original whose custody snapshot %s', (_, custody) => {
    const original = Buffer.from('signed decision');
    attach(original, custody);
    const fileId = attach(reviewDocument(sha256(original)));
    expect(review().inspect(event, 'QUALIFICATION', fileId)).toEqual({
      issue: 'An original cited by the external decision is absent from its case or differs from its recorded SHA-256.',
    });
  });
});
