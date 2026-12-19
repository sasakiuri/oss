import { describe, expect, it, vi } from 'vitest';

import { officialListState, type ResultPublicationReadiness } from '@/main/modules/result-publication';
import { VerifiedResultsBookResultSnapshotSource } from '@/main/modules/results-books/infra/VerifiedResultsBookResultSnapshotSource';
import type { ResultVerificationStatusDto } from '@/shared/ipc/contracts';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const RESULT_ID = '22222222-2222-4222-8222-222222222222';
const PARTICIPANT_ID = '33333333-3333-4333-8333-333333333333';
const APPROVAL_ID = '44444444-4444-4444-8444-444444444444';
const REVISION = 'a'.repeat(64);

const verification = {
  eventId: EVENT_ID,
  resultScope: 'QUALIFICATION',
  snapshotRevision: 'b'.repeat(64),
  results: [
    {
      resultId: RESULT_ID,
      participantId: PARTICIPANT_ID,
      rank: 1,
      playerName: 'Athlete A',
      affiliation: 'Nation A',
      totalScore: 632.4,
      classificationCode: null,
      status: 'confirmed',
    },
  ],
} as ResultVerificationStatusDto;
const readiness: ResultPublicationReadiness = {
  supported: true,
  rows: [],
  resultCount: 1,
  snapshotRevision: 'b'.repeat(64),
  approvalId: APPROVAL_ID,
  approvalSnapshotRevision: 'b'.repeat(64),
  verificationIssues: ['Irregular shot case is unresolved'],
};

function source(approvalId: string) {
  const official = officialListState({ snapshotRevision: REVISION, approvalId }, readiness);
  return new VerifiedResultsBookResultSnapshotSource({
    read: vi.fn(() => ({ verification, readiness, official, projections: { qualification: [], display: [] } })),
  });
}

describe('VerifiedResultsBookResultSnapshotSource', () => {
  it('preserves the projected score and independently reports the Official revision', async () => {
    const snapshot = await source(APPROVAL_ID).load(EVENT_ID, 'QUALIFICATION');

    expect(snapshot).toMatchObject({
      eventId: EVENT_ID,
      resultScope: 'QUALIFICATION',
      snapshotRevision: 'b'.repeat(64),
      officialPublicationRevision: REVISION,
      officialCurrent: false,
      publicationIssues: ['Irregular shot case is unresolved'],
      results: [{ resultId: RESULT_ID, totalScore: 632.4, rank: 1 }],
    });
  });

  it('reports an Official record whose RTS approval is no longer the current one', () => {
    expect(source('replaced-approval').load(EVENT_ID, 'QUALIFICATION').publicationIssues).toEqual([
      'Irregular shot case is unresolved',
      'The current RTS approval no longer matches the Official result workflow',
    ]);
  });
});
