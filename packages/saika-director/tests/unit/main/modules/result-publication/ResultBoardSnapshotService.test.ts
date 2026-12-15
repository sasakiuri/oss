import type { ResultScope } from '@/shared/ipc/contracts';
import { describe, expect, it, vi } from 'vitest';

import type { ResultPublicationReadiness } from '@/main/modules/result-publication';
import {
  ResultBoardSnapshotService,
  type IResultBoardSource,
  type IResultBoardPublication,
  type IResultBoardDeclaration,
} from '@/main/modules/result-publication/application/ResultBoardSnapshotService';

const revision = 'a'.repeat(64);
const changedRevision = 'b'.repeat(64);
function setup(scope: ResultScope = 'QUALIFICATION') {
  const snapshot: Awaited<ReturnType<IResultBoardSource['read']>>['verification'] = {
    eventId: 'event',
    resultScope: scope,
    snapshotRevision: revision,
    currentApproval: { id: 'approval' },
    readyForApproval: true,
    results: [
      {
        resultId: 'result',
        rank: 1,
        playerName: 'Athlete',
        affiliation: 'Team',
        totalScore: 625.4,
        entryStatus: 'COMPETING',
        classificationCode: null,
      },
    ],
  };
  const readiness: ResultPublicationReadiness = {
    supported: true,
    resultCount: 1,
    rows: [],
    snapshotRevision: revision,
    approvalId: 'approval',
    approvalSnapshotRevision: revision,
    verificationIssues: [],
  };
  const publication: ReturnType<IResultBoardPublication['statusWith']> = {
    eventId: 'event',
    resultScope: 'QUALIFICATION',
    currentSnapshotRevision: revision,
    publicationCurrent: true,
    openProtestReferences: [],
    status: 'OFFICIAL',
    approvalId: 'approval',
    postedAt: new Date('2026-09-09T01:00:00Z'),
    protestEndsAt: new Date('2026-09-09T01:10:00Z'),
  };
  const declaration: ReturnType<IResultBoardDeclaration['statusWith']> = {
    eventId: 'event',
    currentSnapshotRevision: revision,
    declarationCurrent: true,
    declaration: { approvalId: 'approval', declaredAt: '2026-09-09T02:00:00.000Z' },
  };
  const source = { read: vi.fn(async () => ({ verification: snapshot, readiness })) };
  const qualifications = { statusWith: vi.fn(() => publication) };
  const finals = { statusWith: vi.fn(() => declaration) };
  return {
    source,
    readiness,
    snapshot,
    qualifications,
    publication,
    finals,
    declaration,
    service: new ResultBoardSnapshotService(source, qualifications, finals, () => new Date('2026-09-09T03:00:00Z')),
  };
}

describe('ResultBoardSnapshotService', () => {
  it.each(['QUALIFICATION', 'FINAL'] as const)(
    'identifies reference-only %s rows before publication',
    async (scope) => {
      const context = setup(scope);
      Object.assign(context.publication, { referenceOnly: true, status: 'DRAFT', publicationCurrent: false });
      Object.assign(context.declaration, { referenceOnly: true, declaration: null, declarationCurrent: false });
      expect(await context.service.getSnapshot('event', scope)).toMatchObject({
        referenceOnly: true,
        state: 'DRAFT',
        results: context.snapshot.results,
        postedAt: null,
      });
    },
  );

  it('returns the exact published rows with the actual posting and protest deadline', async () => {
    const context = setup();
    const result = await context.service.getSnapshot('event', 'QUALIFICATION');
    expect(result).toMatchObject({
      state: 'OFFICIAL',
      snapshotRevision: revision,
      results: context.snapshot.results,
      postedAt: '2026-09-09T01:00:00.000Z',
      protestEndsAt: '2026-09-09T01:10:00.000Z',
    });
    expect(context.finals.statusWith).not.toHaveBeenCalled();
  });

  it.each(['PRELIMINARY', 'PROTEST_PENDING', 'PROTEST_CLOSED'] as const)(
    'preserves %s without requiring approval',
    async (status) => {
      const context = setup();
      context.publication.status = status;
      context.snapshot.currentApproval = null;
      context.snapshot.readyForApproval = false;
      expect((await context.service.getSnapshot('event', 'QUALIFICATION')).state).toBe(status);
    },
  );

  it('publishes only the pending-protest annotation for the current bulletin during deadline review', async () => {
    const context = setup();
    context.publication.status = 'DEADLINE_REVIEW';
    context.publication.protestEndsAt = null;
    context.publication.openProtestReferences = ['Private filing 17'];
    const board = await context.service.getSnapshot('event', 'QUALIFICATION');
    expect(board).toMatchObject({ state: 'DEADLINE_REVIEW', protestPending: true, protestEndsAt: null });
    expect(JSON.stringify(board)).not.toContain('Private filing 17');
    context.publication.publicationCurrent = false;
    const stale = await context.service.getSnapshot('event', 'QUALIFICATION');
    expect(stale.state).toBe('REVIEW_REQUIRED');
    expect(stale.protestPending).toBeUndefined();
  });

  it('labels the rows from one read of the result list and withdraws a publication of another revision', async () => {
    const context = setup();
    context.snapshot.snapshotRevision = changedRevision;
    context.snapshot.results = [{ ...context.snapshot.results[0]!, totalScore: 623.4 }];
    context.publication.currentSnapshotRevision = changedRevision;
    context.publication.publicationCurrent = false;
    const result = await context.service.getSnapshot('event', 'QUALIFICATION');
    expect(result).toMatchObject({
      state: 'REVIEW_REQUIRED',
      snapshotRevision: changedRevision,
      postedAt: null,
      protestEndsAt: null,
      results: [{ totalScore: 623.4 }],
    });
    expect(context.source.read).toHaveBeenCalledTimes(1);
    expect(context.qualifications.statusWith).toHaveBeenCalledWith('event', 'QUALIFICATION', context.readiness);
  });

  it.each(['revocation', 'review issue'] as const)(
    'withdraws Official after a late %s without a score change',
    async (change) => {
      const context = setup();
      if (change === 'revocation') context.snapshot.currentApproval = null;
      else context.snapshot.readyForApproval = false;
      expect((await context.service.getSnapshot('event', 'QUALIFICATION')).state).toBe('REVIEW_REQUIRED');
    },
  );

  it('uses the final declaration and never a qualification protest timer', async () => {
    const context = setup('FINAL');
    expect(await context.service.getSnapshot('event', 'FINAL')).toMatchObject({
      state: 'FINAL',
      postedAt: '2026-09-09T02:00:00.000Z',
      protestEndsAt: null,
    });
    expect(context.qualifications.statusWith).not.toHaveBeenCalled();
    expect(context.finals.statusWith).toHaveBeenCalledWith('event', context.readiness);
    context.declaration.declarationCurrent = false;
    expect((await context.service.getSnapshot('event', 'FINAL')).state).toBe('REVIEW_REQUIRED');
    context.declaration.declaration = null;
    expect((await context.service.getSnapshot('event', 'FINAL')).state).toBe('DRAFT');
  });

  it('rejects cross-event source data', async () => {
    const context = setup();
    context.snapshot.eventId = 'another-event';
    await expect(context.service.getSnapshot('event', 'QUALIFICATION')).rejects.toThrow('another event');
  });
});
