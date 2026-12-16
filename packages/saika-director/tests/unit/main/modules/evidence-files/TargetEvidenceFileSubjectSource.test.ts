import { describe, expect, it } from 'vitest';

import { TargetEvidenceFileSubjectSource } from '@/main/modules/evidence-files/infra/TargetEvidenceFileSubjectSource';
import type { ITargetExaminationRepository } from '@/main/modules/target-examinations';

function source(entryTypes: readonly string[]) {
  const repository = {
    findCaseById: (id: string) => (id === 'case' ? { id } : null),
    findEntriesByCaseIds: (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, entryTypes.map((type) => ({ caseId: id, type }))])),
    findEvidenceByCaseIds: (ids: readonly string[]) =>
      new Map(ids.map((id) => [id, [{ id: 'evidence', caseId: id, contentHashSha256: 'a'.repeat(64) }]])),
  } as unknown as ITargetExaminationRepository;
  return new TargetEvidenceFileSubjectSource(repository);
}

describe('TargetEvidenceFileSubjectSource', () => {
  it('attaches a file to evidence of an open examination only', () => {
    expect(source(['HOLD_RELEASED', 'CLOSED', 'REOPENED']).assertAttachable('case', 'evidence')).toEqual({
      expectedSha256: 'a'.repeat(64),
    });
    expect(() => source(['HOLD_RELEASED', 'CLOSED']).assertAttachable('case', 'evidence')).toThrow(
      'Reopen the examination before importing evidence',
    );
    expect(() => source(['VOID']).assertAttachable('case', 'evidence')).toThrow(
      'Reopen the examination before importing evidence',
    );
    expect(() => source([]).assertAttachable('other', 'evidence')).toThrow('Target examination not found');
    expect(() => source([]).assertAttachable('case', 'other')).toThrow(
      'The evidence item does not belong to this examination',
    );
  });
});
