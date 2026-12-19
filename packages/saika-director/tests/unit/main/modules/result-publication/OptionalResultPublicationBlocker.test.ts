import { allPublicationReviews } from '../../../../helpers/resultCollaborators';
import { describe, expect, it, vi } from 'vitest';

import { OptionalResultPublicationBlocker, PublicationHolds } from '@/main/modules/result-publication';

describe('Optional publication checks', () => {
  it('switches individual checks at runtime without suppressing the other source or its review', () => {
    let enabled = true;
    const ledger = { getIssues: vi.fn(() => ['IR was voided']) };
    const settings = vi.fn((_event: string, _scope: string) => ({
      ...allPublicationReviews,
      requireIncidentReports: enabled,
    }));
    const holds = new PublicationHolds(
      [
        new OptionalResultPublicationBlocker(ledger, 'requireIncidentReports'),
        { getIssues: () => ['Final recovery is unresolved'] },
      ],
      settings,
    );
    const verified = {
      supported: true,
      rows: [],
      resultCount: 8,
      snapshotRevision: 'revision',
      approvalId: 'approval',
      approvalSnapshotRevision: 'revision',
      verificationIssues: [],
    };
    expect(holds.guard('event', 'FINAL', verified).verificationIssues).toEqual([
      'IR was voided',
      'Final recovery is unresolved',
    ]);
    expect(settings).toHaveBeenCalledExactlyOnceWith('event', 'FINAL');
    enabled = false;
    expect(holds.guard('event', 'FINAL', verified).verificationIssues).toEqual(['Final recovery is unresolved']);
    expect(ledger.getIssues).toHaveBeenCalledTimes(1);
    enabled = true;
    expect(holds.guard('event', 'FINAL', verified).verificationIssues).toHaveLength(2);
  });
});
