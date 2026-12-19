import { allPublicationReviews } from '../../../../helpers/resultCollaborators';
import { describe, expect, it, vi } from 'vitest';

import {
  PublicationHolds,
  type IResultPublicationBlocker,
  type ResultPublicationReadiness,
} from '@/main/modules/result-publication';

describe('PublicationHolds', () => {
  it('adds independent blockers to a readiness without changing what the verification derived', () => {
    const verified: ResultPublicationReadiness = {
      supported: true,
      rows: [],
      resultCount: 8,
      snapshotRevision: 'a'.repeat(64),
      approvalId: 'approval-1',
      approvalSnapshotRevision: 'a'.repeat(64),
      verificationIssues: ['Result verification is pending'],
    };
    const firstBlocker: IResultPublicationBlocker = {
      getIssues: vi.fn().mockReturnValue(['Open irregular shot case', 'Duplicate issue']),
    };
    const secondBlocker: IResultPublicationBlocker = {
      getIssues: vi.fn().mockReturnValue(['Duplicate issue', 'Backup evidence unavailable']),
    };

    const readiness = new PublicationHolds([firstBlocker, secondBlocker], () => allPublicationReviews).guard(
      'event-1',
      'FINAL',
      verified,
    );

    expect(readiness).toEqual({
      supported: true,
      rows: [],
      resultCount: 8,
      snapshotRevision: 'a'.repeat(64),
      approvalId: 'approval-1',
      approvalSnapshotRevision: 'a'.repeat(64),
      verificationIssues: [
        'Result verification is pending',
        'Open irregular shot case',
        'Duplicate issue',
        'Backup evidence unavailable',
      ],
    });
    expect(firstBlocker.getIssues).toHaveBeenCalledWith('event-1', 'FINAL', allPublicationReviews);
    expect(secondBlocker.getIssues).toHaveBeenCalledWith('event-1', 'FINAL', allPublicationReviews);
  });
});
