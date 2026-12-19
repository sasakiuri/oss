import type Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { EvidenceHoldCompetitionDataGuard } from '@/main/modules/target-examinations/application/EvidenceHoldCompetitionDataGuard';
import { TargetExaminationCase } from '@/main/modules/target-examinations/domain/TargetExaminationCase';
import { TargetEvidenceFileSubjectSource } from '@/main/modules/evidence-files/infra/TargetEvidenceFileSubjectSource';
import {
  TargetExaminationEntry,
  getTargetExaminationState,
} from '@/main/modules/target-examinations/domain/TargetExaminationEntry';
import { TargetExaminationEvidence } from '@/main/modules/target-examinations/domain/TargetExaminationEvidence';
import { CaseScopeLink } from '@/main/domain/caseScope';
import { SqliteTargetExaminationRepository } from '@/main/modules/target-examinations/infra/SqliteTargetExaminationRepository';

import { migratedDatabase } from '../../../../../helpers/database';

const COMPETITION_ID = '11111111-1111-4111-8111-111111111111';
const LANE_ID = '33333333-3333-4333-8333-333333333333';

describe('SqliteTargetExaminationRepository', () => {
  let database: Database.Database;
  let repository: SqliteTargetExaminationRepository;

  beforeEach(() => {
    database = migratedDatabase();
    database.pragma('foreign_keys = ON');
    repository = new SqliteTargetExaminationRepository(database);
  });

  afterEach(() => database.close());

  it('restores the recorded fields without normalizing them as a new report', () => {
    const occurredAt = new Date('2026-12-10T18:34:00Z');
    const recorded = {
      ...createCase(),
      occurredAt,
      athleteName: ' Original ',
      summary: ' Initial report ',
      relayNumber: 3,
      shotId: 'shot-id',
    };
    const input = { ...recorded, extra: 'not recorded' };
    const restored = TargetExaminationCase.reconstruct(input);
    expect(restored).toEqual(recorded);
    expect(Object.keys(restored)).toEqual([
      'id',
      'issueKind',
      'occurredAt',
      'laneId',
      'firingPointNumber',
      'relayNumber',
      'athleteName',
      'shotId',
      'summary',
      'details',
      'ruleReferences',
      'openedBy',
      'createdAt',
    ]);
    expect(restored.occurredAt).not.toBe(occurredAt);
    expect(Object.isFrozen(restored)).toBe(true);
  });

  it('normalizes new evidence but restores only the original custody fields', () => {
    const props = {
      caseId: 'case-1',
      type: 'CONTROL_SHEET',
      description: ' Sheet ',
      reference: ' Box 3 ',
      contentHashSha256: 'AB'.repeat(32),
      collectedBy: ' Clerk ',
      collectedAt: new Date('2026-08-31T01:01:00Z'),
      recordedAt: new Date('2026-08-31T01:02:00Z'),
    } as const;
    const created = TargetExaminationEvidence.create(props);
    expect(created).toMatchObject({
      ...props,
      description: 'Sheet',
      reference: 'Box 3',
      contentHashSha256: 'ab'.repeat(32),
      collectedBy: 'Clerk',
    });
    const stored = { id: created.id, ...props };
    const input = { ...stored, extra: 'ignored' };
    const restored = TargetExaminationEvidence.reconstruct(input);
    expect(restored).toEqual(stored);
    expect(restored.collectedAt).not.toBe(props.collectedAt);
    expect(restored.recordedAt).not.toBe(props.recordedAt);
    expect(Object.isFrozen(restored)).toBe(true);
  });

  it('rolls back a case on duplicate scope and reads equal-time links in insertion order', () => {
    const examination = createCase();
    const caseId = examination.id;
    const link = (scopeId: string) =>
      CaseScopeLink.create({
        caseId,
        scopeType: 'EVENT',
        scopeId,
        linkedAt: new Date('2026-08-31T01:00:01Z'),
        linkedBy: 'Examiner',
        note: 'Original',
      });
    const first = link('z');
    const second = link('a');
    expect(() => repository.appendCase(examination, [first, link('z')])).toThrow(/UNIQUE/);
    expect(repository.findCaseById(caseId)).toBeNull();
    repository.appendCase(examination, [first]);
    repository.appendScope(second);
    expect(repository.findScopesByCaseIds([]).size).toBe(0);
    expect(repository.findScopesByCaseIds([caseId]).get(caseId)).toEqual([first, second]);
    const input = { ...first, extra: 'ignored' };
    const restored = CaseScopeLink.reconstruct(input);
    expect(restored).toEqual(first);
    expect(restored.linkedAt).not.toBe(first.linkedAt);
    expect(Object.isFrozen(restored)).toBe(true);
  });

  it('persists scoped cases, custody evidence, and same-instant entries in append order', () => {
    const examination = createCase();
    const scope = CaseScopeLink.create({
      caseId: examination.id,
      scopeType: 'COMPETITION',
      scopeId: COMPETITION_ID,
      linkedBy: 'RTS Officer A',
      linkedAt: new Date('2026-08-31T01:00:01.000Z'),
    });
    const item = TargetExaminationEvidence.create({
      caseId: examination.id,
      type: 'CONTROL_SHEET',
      description: 'Control sheet from firing point 12',
      collectedBy: 'RTS Officer A',
      collectedAt: new Date('2026-08-31T01:01:00.000Z'),
      recordedAt: new Date('2026-08-31T01:02:00.000Z'),
    });
    const recordedAt = new Date('2026-08-31T01:03:00.000Z');
    const note = TargetExaminationEntry.create({
      caseId: examination.id,
      type: 'NOTE',
      statement: 'Target isolated pending examination',
      officialName: 'RTS Officer A',
      recordedAt,
    });
    const release = TargetExaminationEntry.create({
      caseId: examination.id,
      type: 'HOLD_RELEASED',
      statement: 'Release authorized',
      ruleReference: 'ISSF 6.10.8.3',
      officialName: 'RTS Jury A',
      recordedAt,
    });

    repository.appendCase(examination, [scope]);
    repository.appendEvidence(item);
    repository.appendEntry(note);
    repository.appendEntry(release);

    expect(repository.findCaseById(examination.id)).toEqual(examination);
    expect(repository.findAllCases()).toEqual([examination]);
    expect(repository.findCasesByScope({ scopeType: 'COMPETITION', scopeId: COMPETITION_ID })).toEqual([examination]);
    expect(repository.findScopesByCaseIds([examination.id]).get(examination.id)).toEqual([scope]);
    expect(repository.findEvidenceByCaseIds([examination.id]).get(examination.id)).toEqual([item]);
    expect(repository.findEntriesByCaseIds([examination.id]).get(examination.id)).toEqual([note, release]);
    expect(() =>
      new EvidenceHoldCompetitionDataGuard(repository).assertAllowed({
        operation: 'RESET_LANE_SESSION',
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
      }),
    ).not.toThrow();
  });

  it('reinstates the hold when reopening after the clock moves back', () => {
    const examination = createCase();
    const caseId = examination.id;
    const scope = CaseScopeLink.create({
      caseId,
      scopeType: 'COMPETITION',
      scopeId: COMPETITION_ID,
      linkedBy: 'Examiner',
    });
    repository.appendCase(examination, [scope]);
    const evidence = TargetExaminationEvidence.create({
      caseId,
      type: 'OTHER',
      description: 'Original',
      collectedBy: 'Examiner',
      collectedAt: new Date(1000),
    });
    repository.appendEvidence(evidence);
    function append(type: 'REOPENED' | 'CLOSED' | 'HOLD_RELEASED', seconds: number) {
      const entry = TargetExaminationEntry.create({
        caseId,
        type,
        statement: 'Reviewed evidence',
        officialName: 'Jury',
        recordedAt: new Date(seconds * 1000),
      });
      repository.appendEntry(entry);
      return entry;
    }
    append('HOLD_RELEASED', 4);
    append('CLOSED', 5);
    const last = append('REOPENED', 3);
    expect(repository.latestClosure(caseId)).toEqual({ kind: 'REOPENED', id: last.id });
    const entries = repository.findEntriesByCaseIds([caseId]).get(caseId)!;
    expect(getTargetExaminationState(entries)).toEqual({ status: 'OPEN', evidenceHoldActive: true });
    expect(new TargetEvidenceFileSubjectSource(repository).assertAttachable(caseId, evidence.id)).toEqual({
      expectedSha256: null,
    });
    expect(() =>
      new EvidenceHoldCompetitionDataGuard(repository).assertAllowed({
        operation: 'RESET_LANE_SESSION',
        competitionId: COMPETITION_ID,
        laneId: LANE_ID,
      }),
    ).toThrow('Evidence hold is active');
  });

  it('applies whole-competition holds to every Lane and rejects mutation or deletion', () => {
    const examination = createCase(null);
    const scope = CaseScopeLink.create({
      caseId: examination.id,
      scopeType: 'COMPETITION',
      scopeId: COMPETITION_ID,
      linkedBy: 'RTS Officer A',
    });
    repository.appendCase(examination, [scope]);

    expect(() =>
      new EvidenceHoldCompetitionDataGuard(repository).assertAllowed({
        operation: 'RESET_LANE_SESSION',
        competitionId: COMPETITION_ID,
        laneId: '44444444-4444-4444-8444-444444444444',
      }),
    ).toThrow(`Evidence hold is active for target examination ${examination.id.slice(0, 8)};`);
    expect(() =>
      database.prepare('UPDATE target_examination_cases SET summary = ? WHERE id = ?').run('Changed', examination.id),
    ).toThrow('append-only');
    expect(() => database.prepare('DELETE FROM target_examination_scope_links WHERE id = ?').run(scope.id)).toThrow(
      'append-only',
    );
  });
});

function createCase(laneId: string | null = LANE_ID): TargetExaminationCase {
  return TargetExaminationCase.create({
    issueKind: 'NO_SHOT_INDICATION',
    occurredAt: new Date('2026-08-31T01:00:00.000Z'),
    ...(laneId ? { laneId } : {}),
    firingPointNumber: laneId ? 12 : undefined,
    summary: 'Expected shot was not shown',
    details: 'The EST monitor did not change after the athlete reported firing.',
    ruleReferences: 'ISSF 6.10.5, 6.10.8',
    openedBy: 'RTS Officer A',
    createdAt: new Date('2026-08-31T01:00:01.000Z'),
  });
}
