import { describe, expect, it, vi } from 'vitest';

import {
  FinalResultDeclaration,
  OfficialResultLists,
  officialListState,
  type ResultPublicationReadiness,
} from '@/main/modules/result-publication';
import {
  createOfficialPublishedEntry,
  createPreliminaryPublishedEntry,
} from '@/main/modules/result-publication/domain/ResultPublicationEntry';

const EVENT_ID = '11111111-1111-4111-8111-111111111111';
const APPROVAL_ID = '44444444-4444-4444-8444-444444444444';
const REVISION = 'a'.repeat(64);
const record = { snapshotRevision: REVISION, approvalId: APPROVAL_ID };
const approved: ResultPublicationReadiness = {
  supported: true,
  rows: [],
  resultCount: 8,
  snapshotRevision: REVISION,
  approvalId: APPROVAL_ID,
  approvalSnapshotRevision: REVISION,
  verificationIssues: [],
};

describe('officialListState', () => {
  it('reports no Official revision before one is recorded', () => {
    expect(officialListState(null, approved)).toEqual({ revision: null, approvalCurrent: false, current: false });
  });

  it('keeps the recorded revision current under its approval with no issue', () => {
    expect(officialListState(record, approved)).toEqual({ revision: REVISION, approvalCurrent: true, current: true });
  });

  it.each([
    ['revocation', { approvalId: null, approvalSnapshotRevision: null }, false],
    ['replaced approval', { approvalId: 'other-approval' }, false],
    ['review issue', { verificationIssues: ['Irregular shot case is unresolved'] }, true],
    [
      'publication hold',
      { preliminaryHolds: ['Undecoded original'], verificationIssues: ['Undecoded original'] },
      true,
    ],
    ['unsupported profile', { supported: false, verificationIssues: ['Profile review required'] }, true],
  ] as const)('withdraws Official after a late %s without a score change', (_change, change, approvalCurrent) => {
    expect(officialListState(record, { ...approved, ...change })).toEqual({
      revision: REVISION,
      approvalCurrent,
      current: false,
    });
  });

  it('withdraws Official when the result list changed', () => {
    const changed = 'b'.repeat(64);
    expect(
      officialListState(record, { ...approved, snapshotRevision: changed, approvalSnapshotRevision: changed }),
    ).toMatchObject({ revision: REVISION, approvalCurrent: true, current: false });
  });
});

describe('OfficialResultLists', () => {
  const preliminary = createPreliminaryPublishedEntry({
    eventId: EVENT_ID,
    resultScope: 'QUALIFICATION',
    snapshotRevision: REVISION,
    postedAt: new Date('2026-09-02T05:00:00.000Z'),
    protestEndsAt: new Date('2026-09-02T05:30:00.000Z'),
    officialName: 'RTS Officer',
  });
  const official = createOfficialPublishedEntry({
    eventId: EVENT_ID,
    resultScope: 'QUALIFICATION',
    preliminaryId: preliminary.id,
    snapshotRevision: REVISION,
    approvalId: APPROVAL_ID,
    officialName: 'RTS Officer',
    publishedAt: new Date('2026-09-02T06:00:00.000Z'),
  });
  const declaration = FinalResultDeclaration.create({
    eventId: EVENT_ID,
    snapshotRevision: REVISION,
    approvalId: APPROVAL_ID,
    finalProtestsResolved: true,
    resultProcessConfirmed: true,
    statement: 'RESULTS ARE FINAL',
    officialName: 'CRO',
  });

  it('takes a Qualification Official revision from its Official publication', () => {
    const lists = new OfficialResultLists({ findByEvent: () => [preliminary, official] }, { findByEvent: () => null });
    expect(lists.recorded(EVENT_ID, 'QUALIFICATION')).toEqual(record);
    expect(lists.isOfficial(EVENT_ID, 'QUALIFICATION')).toBe(true);
    const posted = new OfficialResultLists({ findByEvent: () => [preliminary] }, { findByEvent: () => null });
    expect(posted.recorded(EVENT_ID, 'QUALIFICATION')).toBeNull();
    expect(posted.isOfficial(EVENT_ID, 'QUALIFICATION')).toBe(false);
  });

  it('uses the RESULTS ARE FINAL declaration as the Official Final revision', () => {
    const publications = { findByEvent: vi.fn(() => []) };
    const lists = new OfficialResultLists(publications, { findByEvent: () => declaration });
    expect(lists.recorded(EVENT_ID, 'FINAL')).toEqual(record);
    expect(publications.findByEvent).not.toHaveBeenCalled();
    expect(lists.isOfficial(EVENT_ID, 'FINAL')).toBe(true);
    // A Final declaration does not make the Qualification list Official.
    expect(lists.isOfficial(EVENT_ID, 'QUALIFICATION')).toBe(false);
  });

  it('counts a Final journal publication recorded before Finals were declared as Official', () => {
    const legacy = { ...official, resultScope: 'FINAL' as const };
    const lists = new OfficialResultLists({ findByEvent: () => [legacy] }, { findByEvent: () => null });
    expect(lists.isOfficial(EVENT_ID, 'FINAL')).toBe(true);
    expect(lists.recorded(EVENT_ID, 'FINAL')).toBeNull();
  });
});
