import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { ResultListStateReader, type ResultPublicationReadiness } from '@/main/modules/result-publication';
import type { ResultVerificationStatusDto } from '@/shared/ipc/contracts';

describe('ResultListStateReader', () => {
  const db = new Database(':memory:');
  afterEach(() => expect(db.inTransaction).toBe(false));

  it('reads the verification, its readiness and the holds in one read transaction', () => {
    const readiness: ResultPublicationReadiness = {
      supported: true,
      resultCount: 1,
      rows: [],
      snapshotRevision: 'a'.repeat(64),
      approvalId: null,
      approvalSnapshotRevision: null,
      verificationIssues: [],
    };
    const verification = { eventId: 'event', resultScope: 'QUALIFICATION' } as ResultVerificationStatusDto;
    const readsInTransaction: boolean[] = [];
    const reader = new ResultListStateReader(
      {
        read: () => {
          readsInTransaction.push(db.inTransaction);
          return { verification, readiness };
        },
      },
      {
        guard: (_eventId, _scope, read) => {
          readsInTransaction.push(db.inTransaction);
          return { ...read, verificationIssues: ['Open protest'] };
        },
      },
      (read) => db.transaction(read)(),
    );

    expect(reader.read('event', 'QUALIFICATION')).toEqual({
      verification,
      readiness: { ...readiness, verificationIssues: ['Open protest'] },
    });
    expect(reader.getCurrent('event', 'QUALIFICATION').verificationIssues).toEqual(['Open protest']);
    expect(readsInTransaction).toEqual([true, true, true, true]);
  });
});
