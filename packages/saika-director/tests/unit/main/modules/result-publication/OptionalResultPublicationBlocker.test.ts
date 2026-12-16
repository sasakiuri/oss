import { describe, expect, it, vi } from 'vitest';

import { OptionalResultPublicationBlocker, PublicationHolds } from '@/main/modules/result-publication';

describe('Optional publication checks', () => {
  it('switches individual checks at runtime without suppressing the other source or its review', () => {
    let enabled = true;
    const ledger = { getIssues: vi.fn(() => ['IR was voided']) };
    const holds = new PublicationHolds([
      new OptionalResultPublicationBlocker(ledger, () => enabled),
      { getIssues: () => ['Final recovery is unresolved'] },
    ]);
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
    enabled = false;
    expect(holds.guard('event', 'FINAL', verified).verificationIssues).toEqual(['Final recovery is unresolved']);
    expect(ledger.getIssues).toHaveBeenCalledTimes(1);
    enabled = true;
    expect(holds.guard('event', 'FINAL', verified).verificationIssues).toHaveLength(2);
  });
});
