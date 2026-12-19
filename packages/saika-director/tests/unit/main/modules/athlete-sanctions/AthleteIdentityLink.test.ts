import { describe, it, expect } from 'vitest';
import { AthleteIdentityLinkEntry } from '@/main/modules/athlete-sanctions/domain/AthleteIdentityLink';

describe('AthleteIdentityLinkEntry', () => {
  it('keeps the original athlete, entry and event snapshots distinct through a reversal', () => {
    const fields = {
      athleteIdentityId: 'athlete',
      participantId: 'entry',
      eventIdSnapshot: 'event',
      eventNameSnapshot: '10m Rifle',
      playerNameSnapshot: 'Sam',
      issfIdSnapshot: '12345',
    };
    const recordedAt = new Date('2026-12-08T04:03:21Z');
    const link = AthleteIdentityLinkEntry.link({
      ...fields,
      id: 'link',
      linkBasis: 'ISSF_ID',
      statement: 'Checked',
      officialName: 'Alex',
      recordedAt,
    });
    expect(link).toMatchObject({
      ...fields,
      recordedAt,
      entryType: 'LINKED',
      correctsLinkId: null,
      reversesLinkId: null,
    });
    expect(link.recordedAt).not.toBe(recordedAt);
    const reversal = AthleteIdentityLinkEntry.unlink(link, {
      id: 'reversal',
      statement: 'Corrected',
      officialName: 'Chris',
    });
    expect(reversal).toMatchObject({ ...fields, entryType: 'UNLINKED', reversesLinkId: 'link' });
    const restored = AthleteIdentityLinkEntry.reconstruct(reversal);
    expect(restored).toEqual(reversal);
    expect(Object.isFrozen(restored)).toBe(true);
  });
});
