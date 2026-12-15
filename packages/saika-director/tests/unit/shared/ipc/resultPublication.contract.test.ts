import { describe, expect, it } from 'vitest';

import { resultPublicationContract } from '@/shared/ipc/contracts';

const command = {
  eventId: '11111111-1111-4111-8111-111111111111',
  officialName: 'RTS Officer',
  expectedPublicationRevision: '0',
};
const posting = { snapshotRevision: 'a'.repeat(64), location: 'Main board' };

describe('result publication contract', () => {
  it('publishes only Qualification result lists; a Final is declared', () => {
    const { publishPreliminary, publishOfficial, getStatus } = resultPublicationContract.procedures;
    expect(publishPreliminary.input.safeParse({ ...command, resultScope: 'QUALIFICATION', posting }).success).toBe(
      true,
    );
    expect(publishPreliminary.input.safeParse({ ...command, resultScope: 'FINAL', posting }).success).toBe(false);
    expect(publishOfficial.input.safeParse({ ...command, resultScope: 'QUALIFICATION' }).success).toBe(true);
    expect(publishOfficial.input.safeParse({ ...command, resultScope: 'FINAL' }).success).toBe(false);
    // Reading the publication status of either list stays available.
    expect(getStatus.input.safeParse({ eventId: command.eventId, resultScope: 'FINAL' }).success).toBe(true);
  });
});
