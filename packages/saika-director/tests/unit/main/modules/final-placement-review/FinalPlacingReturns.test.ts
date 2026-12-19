import { SqliteTargetExaminationRepository } from '@/main/modules/target-examinations/infra/SqliteTargetExaminationRepository';
import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import { createResultStorage } from '@/main/composition/createResultStorage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { FinalPlacingReturnService } from '@/main/modules/final-placement-review/application/FinalPlacingReturnService';
import { SqliteFinalPlacingReturnRepository } from '@/main/modules/final-placement-review/infra/SqliteFinalPlacingReturnRepository';
import { SqliteEventEvidenceOriginals } from '@/main/modules/evidence-files/infra/SqliteEventEvidenceOriginals';
import type { FinalResultsSnapshot } from '@/main/modules/results';
import type { FinalRankedResultDto } from '@/shared/ipc/contracts';

import { migratedDatabase } from '../../../../helpers/database';

const CHAMPIONSHIP_ID = '11111111-1111-4111-8111-111111111111';
const EVENT_ID = '22222222-2222-4222-8222-222222222222';
const COMPETITION_ID = '33333333-3333-4333-8333-333333333333';
const RECEIPT_ID = '44444444-4444-4444-8444-444444444444';
const FINGERPRINT = 'f'.repeat(64);
const SCORING = 'a'.repeat(64);
const RECORDED_AT = '2026-09-01T00:00:00.000Z';
const sha256 = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');
const athletes = [randomUUID(), randomUUID(), randomUUID()];
const results = athletes.map(() => randomUUID());

describe('Final placing returns', () => {
  let db: Database.Database;
  let caseId: string;
  const returns = () =>
    new FinalPlacingReturnService(
      new SqliteFinalPlacingReturnRepository(db),
      new SqliteEventEvidenceOriginals(db, new SqliteTargetExaminationRepository(db)),
      createResultStorage(db),
    );

  beforeEach(() => {
    db = migratedDatabase();
    db.prepare("INSERT INTO championships (id, name, date, venue) VALUES (?, 'Cup', '2026-09-01', 'Range')").run(
      CHAMPIONSHIP_ID,
    );
    db.prepare(
      `INSERT INTO events (id, championship_id, name, event_type, round, sort_order,
        rule_pack_id, rule_pack_schema_version, rule_pack_fingerprint_sha256)
       VALUES (?, ?, 'Final', 'AR60_FINAL', 'Final', 0, 'issf-2026-ar60-final', 1, ?)`,
    ).run(EVENT_ID, CHAMPIONSHIP_ID, FINGERPRINT);
    athletes.forEach((id, index) => {
      db.prepare(
        "INSERT INTO participants (id, event_id, player_name, affiliation, sort_order) VALUES (?, ?, ?, 'Club', ?)",
      ).run(id, EVENT_ID, `Athlete ${index}`, index);
      db.prepare(
        `INSERT INTO final_results (id, event_id, participant_id, player_name, affiliation, firing_point_number,
          stage1_shots, stage1_total, stage2_shots, stage2_total, total_score, final_rank, status, source_competition_id)
         VALUES (?, ?, ?, ?, 'Club', ?, '[]', 0, '[]', 0, 250, ?, 'finished', ?)`,
      ).run(results[index], EVENT_ID, id, `Athlete ${index}`, index + 1, index + 1, COMPETITION_ID);
    });
    caseId = randomUUID();
    db.prepare(
      `INSERT INTO target_examination_cases (id, issue_kind, occurred_at, summary, details, rule_references, opened_by, created_at)
       VALUES (?, 'SIGHTING_COMPLAINT', ?, 'Tie', 'Supplementary return', 'ISSF 6.15', 'RTS', ?)`,
    ).run(caseId, RECORDED_AT, RECORDED_AT);
    db.prepare(
      `INSERT INTO target_examination_scope_links (id, case_id, scope_type, scope_id, linked_by, linked_at)
       VALUES (?, ?, 'EVENT', ?, 'RTS', ?)`,
    ).run(randomUUID(), caseId, EVENT_ID, RECORDED_AT);
  });
  afterEach(() => db.close());

  function attach(bytes: Buffer, fileName: string, options: { store?: boolean; snapshotCaseId?: string } = {}) {
    const evidenceId = randomUUID();
    const fileId = randomUUID();
    const digest = sha256(bytes);
    db.prepare(
      `INSERT INTO target_examination_evidence (id, case_id, evidence_type, description, content_hash_sha256, collected_by, collected_at, recorded_at)
       VALUES (?, ?, 'OTHER', 'Return', ?, 'RTS', ?, ?)`,
    ).run(evidenceId, caseId, digest, RECORDED_AT, RECORDED_AT);
    if (options.store !== false)
      db.prepare('INSERT OR IGNORE INTO evidence_file_contents (sha256, content) VALUES (?, ?)').run(digest, bytes);
    db.prepare('INSERT INTO evidence_files (id, evidence_id, snapshot_json) VALUES (?, ?, ?)').run(
      fileId,
      evidenceId,
      JSON.stringify({
        id: fileId,
        caseId: options.snapshotCaseId ?? caseId,
        evidenceId,
        fileName,
        sha256: digest,
        sizeBytes: bytes.byteLength,
      }),
    );
    return { fileId, sha256: digest };
  }

  function paper(overrides: Record<string, unknown> = {}, rows = [0, 1].map((index) => row(index, 2 - index))) {
    return {
      format: 'saika-final-placing-return-v1',
      receiptId: RECEIPT_ID,
      eventId: EVENT_ID,
      sourceCompetitionId: COMPETITION_ID,
      rulePack: {
        id: 'issf-2026-ar60-final',
        schemaVersion: 1,
        fingerprint: { algorithm: 'SHA-256', value: FINGERPRINT },
      },
      ruleReference: 'ISSF 6.15.1',
      rows,
      ...overrides,
    };
  }

  function row(index: number, rank: number, ordinaryTotal = 250) {
    return {
      resultId: results[index]!,
      participantId: athletes[index]!,
      rank,
      ordinaryTotal,
      supplementalScoresX10: [104],
    };
  }

  function snapshot(overrides: Partial<FinalResultsSnapshot> = {}): FinalResultsSnapshot {
    return {
      eventId: EVENT_ID,
      scoringRevision: SCORING,
      currentPlacementReviewId: null,
      results: athletes.map(
        (participantId, index) =>
          ({
            id: results[index]!,
            participantId,
            rank: index + 1,
            classificationCode: null,
            status: 'finished',
            totalScore: 250,
          }) as FinalRankedResultDto,
      ),
      ...overrides,
    };
  }

  const json = (value: unknown) => Buffer.from(JSON.stringify(value));
  const input = (fileId: string, scoringRevision = SCORING) => ({
    eventId: EVENT_ID,
    fileId,
    scoringRevision,
    officialName: 'RTS Chair',
  });

  it('lists the event originals with intact custody and the returns filed from them', () => {
    const filed = attach(json(paper()), 'b-return.json');
    attach(Buffer.from('other'), 'a-note.txt');
    attach(Buffer.from('elsewhere'), 'c-elsewhere.txt', { snapshotCaseId: randomUUID() });
    const branch = returns().file(input(filed.fileId), snapshot());

    const register = returns().list(EVENT_ID);
    expect(register.attachments.map((attachment) => attachment.fileName)).toEqual(['a-note.txt', 'b-return.json']);
    expect(register.branches).toEqual([branch]);
    expect(branch).toMatchObject({
      fileId: filed.fileId,
      fileName: 'b-return.json',
      sha256: filed.sha256,
      scoringRevision: SCORING,
      recordedBy: 'RTS Chair',
      paper: { receiptId: RECEIPT_ID, rows: [{ rank: 2 }, { rank: 1 }] },
    });
  });

  it('reads the filed Final records only once per check and never on a receipt retry', () => {
    const storage = createResultStorage(db);
    const links = vi.spyOn(storage.eventResultRows, 'links');
    const service = new FinalPlacingReturnService(
      new SqliteFinalPlacingReturnRepository(db),
      new SqliteEventEvidenceOriginals(db, new SqliteTargetExaminationRepository(db)),
      storage,
    );
    const { fileId } = attach(json(paper()), 'return.json');
    const branch = service.file(input(fileId), snapshot());
    expect(links).toHaveBeenCalledExactlyOnceWith(EVENT_ID, 'FINAL');
    expect(service.file(input(fileId), snapshot())).toEqual(branch);
    expect(links).toHaveBeenCalledTimes(1);
    expect(service.forReview(branch.id, snapshot())).toEqual(branch.paper);
    expect(links).toHaveBeenCalledTimes(2);
  });

  it('files a receipt once and refuses the same receipt from another original or scoring revision', () => {
    const filed = attach(json(paper()), 'return.json');
    const first = returns().file(input(filed.fileId), snapshot());
    expect(returns().file(input(filed.fileId), snapshot({ scoringRevision: 'b'.repeat(64) }))).toEqual(first);
    expect(() => returns().file(input(filed.fileId, 'b'.repeat(64)), snapshot())).toThrow(
      'Supplementary return receipt already filed with another original or scoring revision',
    );
    const copy = attach(json({ ...paper(), ruleReference: 'ISSF 6.15.1 copy' }), 'copy.json');
    expect(() => returns().file(input(copy.fileId), snapshot())).toThrow(
      'Supplementary return receipt already filed with another original or scoring revision',
    );
  });

  it.each([
    [
      'is not attached to the event',
      () => ({ fileId: randomUUID() }),
      'Supplementary return must be attached to this event',
    ],
    [
      'has no stored original',
      (attachFile: typeof attach) => ({ fileId: attachFile(json(paper()), 'r.json', { store: false }).fileId }),
      'Supplementary return original is missing',
    ],
  ] as const)('refuses a return that %s', (_, file, message) => {
    expect(() => returns().file(input(file(attach).fileId), snapshot())).toThrow(message);
  });

  it.each([
    [
      'answers an older scoring revision',
      paper(),
      snapshot({ scoringRevision: 'b'.repeat(64) }),
      'Final scoring changed; reload before filing',
    ],
    ['names another event', paper({ eventId: randomUUID() }), snapshot(), 'Supplementary return event does not match'],
    [
      'names another Rule Pack edition',
      paper({ rulePack: { id: 'other', schemaVersion: 1, fingerprint: { algorithm: 'SHA-256', value: FINGERPRINT } } }),
      snapshot(),
      'Supplementary return rule edition does not match the filed event',
    ],
    [
      'reorders unequal ordinary totals',
      paper({}, [row(0, 2), row(1, 1, 251)]),
      snapshot(),
      'Supplementary return requires matching finished records with equal ordinary totals',
    ],
    [
      'names another source competition',
      paper({ sourceCompetitionId: randomUUID() }),
      snapshot(),
      'Supplementary return requires matching finished records with equal ordinary totals',
    ],
    [
      'returns places the tied participants did not hold',
      paper({}, [row(0, 3), row(1, 1)]),
      snapshot(),
      'Supplementary return must preserve the set of places for the tied participants',
    ],
  ])('refuses a return that %s', (_, document, current, message) => {
    const filed = attach(json(document), 'return.json');
    expect(() => returns().file(input(filed.fileId), current)).toThrow(message);
    expect(returns().list(EVENT_ID).branches).toEqual([]);
  });

  it('gives a filed return to a placement review only for its scoring revision', () => {
    const filed = attach(json(paper()), 'return.json');
    const branch = returns().file(input(filed.fileId), snapshot());
    expect(returns().forReview(branch.id, snapshot())).toEqual(branch.paper);
    expect(returns().forReview(randomUUID(), snapshot())).toBeNull();
    expect(() => returns().forReview(branch.id, snapshot({ scoringRevision: 'b'.repeat(64) }))).toThrow(
      'Supplementary return refers to a different scoring revision',
    );
  });
});
