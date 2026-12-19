import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';

import { ResultListStateReader, type ResultPublicationReadiness } from '@/main/modules/result-publication';
import type { ResultVerificationStatusDto } from '@/shared/ipc/contracts';

describe('ResultListStateReader', () => {
  const db = new Database(':memory:');
  afterEach(() => expect(db.inTransaction).toBe(false));

  it('reads the verification, its readiness, the holds and the Official record in one read transaction', () => {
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
          return { verification, readiness, projections: { qualification: [], display: [] } };
        },
      },
      {
        guard: (_eventId, _scope, read) => {
          readsInTransaction.push(db.inTransaction);
          return { ...read, verificationIssues: ['Open protest'] };
        },
      },
      {
        recorded: () => {
          readsInTransaction.push(db.inTransaction);
          return { snapshotRevision: 'a'.repeat(64), approvalId: 'approval' };
        },
      },
      (read) => db.transaction(read)(),
    );

    expect(reader.read('event', 'QUALIFICATION')).toEqual({
      verification,
      projections: { qualification: [], display: [] },
      readiness: { ...readiness, verificationIssues: ['Open protest'] },
      // The Official state is judged against the readiness with its holds.
      official: { revision: 'a'.repeat(64), approvalCurrent: false, current: false },
    });
    expect(readsInTransaction).toEqual([true, true, true]);
    readsInTransaction.length = 0;
    expect(reader.getCurrent('event', 'QUALIFICATION').verificationIssues).toEqual(['Open protest']);
    // A readiness check needs verification and holds but no Official record.
    expect(readsInTransaction).toEqual([true, true]);
  });
});
