import type { ResultScope } from '@/shared/ipc/contracts';
import { resultPublicationContract } from '@/shared/ipc/contracts/resultPublication.contract';
import { beforeEach, describe, expect, it } from 'vitest';

import type {
  IResultPublicationPolicyResolver,
  IResultPublicationReadiness,
  PublicationClock,
  ResultPublicationReadiness,
} from '@/main/modules/result-publication/application/ResultPublicationPorts';
import { ResultPublicationService } from '@/main/modules/result-publication/application/ResultPublicationService';
import type { IResultPublicationRepository } from '@/main/modules/result-publication/domain/IResultPublicationRepository';
import type { ResultPublicationEntry } from '@/main/modules/result-publication/domain/ResultPublicationEntry';

const REVISION = 'a'.repeat(64);
const confirmedPosting = {
  eventId: 'event-1',
  resultScope: 'QUALIFICATION' as const,
  officialName: 'RTS Officer',
  posting: { snapshotRevision: REVISION, location: 'Main board' },
};

class MemoryRepository implements IResultPublicationRepository {
  readonly entries: ResultPublicationEntry[] = [];

  append(entry: ResultPublicationEntry): void {
    this.entries.push(entry);
  }

  findByEvent(eventId: string, resultScope: ResultScope): ResultPublicationEntry[] {
    return this.entries.filter((entry) => entry.eventId === eventId && entry.resultScope === resultScope);
  }
}

describe('ResultPublicationService', () => {
  let now: Date;
  let repository: MemoryRepository;
  let readiness: ResultPublicationReadiness;
  let service: ResultPublicationService;

  beforeEach(() => {
    now = new Date('2026-08-29T01:00:00.000Z');
    repository = new MemoryRepository();
    readiness = {
      supported: true,
      resultCount: 8,
      snapshotRevision: REVISION,
      approvalId: null,
      approvalSnapshotRevision: null,
      verificationIssues: ['A current approval is required'],
    };
    const readinessPort: IResultPublicationReadiness = { getCurrent: async () => readiness };
    const policyPort: IResultPublicationPolicyResolver = {
      resolve: async () => ({ scoreProtestWindowMs: 600_000 }),
    };
    const clock: PublicationClock = { now: () => new Date(now.getTime()) };
    service = new ResultPublicationService(repository, readinessPort, policyPort, clock);
  });

  it('keeps the deadline unset when an old client omits the posting confirmation', async () => {
    const input = { eventId: crypto.randomUUID(), resultScope: 'QUALIFICATION' as const, officialName: 'Clerk' };
    expect(resultPublicationContract.procedures.publishPreliminary.input.safeParse(input).success).toBe(false);
    // @ts-expect-error Simulate a client that predates the required posting confirmation.
    await expect(service.publishPreliminary(input)).rejects.toThrow('Confirm the actual posting');
    expect(repository.entries).toEqual([]);
    now = new Date('2026-08-30T01:00:00Z');
    expect(await service.getStatus(input.eventId, input.resultScope)).toMatchObject({
      status: 'DRAFT',
      protestEndsAt: null,
      canPublishOfficial: false,
    });
  });

  it('preserves the original posting and deadline when the same revision is submitted again', async () => {
    const input = {
      eventId: 'event-1',
      resultScope: 'QUALIFICATION' as const,
      officialName: 'Clerk',
      posting: { snapshotRevision: REVISION, location: 'Main board' },
    };
    const first = await service.publishPreliminary(input);
    now = new Date('2026-08-29T01:04:00Z');
    await expect(service.publishPreliminary(input)).rejects.toThrow('already published');
    const current = await service.getStatus(input.eventId, input.resultScope);
    expect(current.preliminaryId).toBe(first.preliminaryId);
    expect(current.postedAt).toEqual(first.postedAt);
    expect(current.protestEndsAt).toEqual(first.protestEndsAt);
    expect(current.history).toHaveLength(1);
  });

  it('uses the injected policy to publish a preliminary result list', async () => {
    const view = await service.publishPreliminary(confirmedPosting);

    expect(view.status).toBe('PRELIMINARY');
    expect(view.protestEndsAt).toEqual(new Date('2026-08-29T01:10:00.000Z'));
    expect(view.canRegisterProtest).toBe(true);
    expect(view.canPublishOfficial).toBe(false);
  });

  it.each(['2026-08-29T01:10:00.000Z', '2026-08-29T01:37:00.000Z'])(
    'applies the exact cutoff in a signed decision for the corrected posting: %s',
    async (protestEndsAt) => {
      const first = await service.publishPreliminary(confirmedPosting);
      const revision = 'b'.repeat(64);
      now = new Date('2026-08-29T01:12:00Z');
      readiness = {
        ...readiness,
        snapshotRevision: revision,
        approvalId: 'approval',
        approvalSnapshotRevision: revision,
        verificationIssues: [],
      };
      const corrected = await service.publishPreliminary({
        ...confirmedPosting,
        posting: { snapshotRevision: revision, location: 'Board' },
      });
      const ruling = {
        eventId: first.eventId,
        resultScope: first.resultScope,
        preliminaryId: corrected.preliminaryId!,
        protestEndsAt,
        issuedBy: 'Meet appeals panel',
        ruleReference: 'Adopted meeting rules §4',
        reason: 'Corrections covered by the signed ruling',
        evidenceReference: 'Signed ruling 17',
        recordedBy: 'Office clerk',
      };
      await expect(service.recordDeadlineRuling({ ...ruling, preliminaryId: first.preliminaryId! })).rejects.toThrow(
        /posting/i,
      );
      await expect(service.recordDeadlineRuling({ ...ruling, evidenceReference: ' ' })).rejects.toThrow(/evidence/i);
      const reviewed = await service.recordDeadlineRuling(ruling);
      expect(reviewed.protestEndsAt?.toISOString()).toBe(protestEndsAt);
      expect(reviewed.history[0]).toEqual(first.history[0]);
      expect(reviewed.history[2]).toMatchObject({
        type: 'DEADLINE_RULING_RECORDED',
        preliminaryId: corrected.preliminaryId,
        issuedBy: ruling.issuedBy,
        recordedBy: ruling.recordedBy,
        evidenceReference: ruling.evidenceReference,
        reason: ruling.reason,
        ruleReference: ruling.ruleReference,
      });
      expect((await service.recordDeadlineRuling(ruling)).history).toEqual(reviewed.history);
      expect(reviewed.canPublishOfficial).toBe(new Date(protestEndsAt) <= now);
      await expect(service.recordDeadlineRuling({ ...ruling, reason: 'Replace the decision' })).rejects.toThrow(
        /already/i,
      );
      now = new Date('2026-08-29T01:40:00Z');
      expect((await service.publishOfficial(confirmedPosting)).status).toBe('OFFICIAL');
    },
  );

  it('records a corrected posting and filings without choosing a new deadline or releasing official results', async () => {
    const original = await service.publishPreliminary(confirmedPosting);
    const revision = 'b'.repeat(64);
    readiness = {
      ...readiness,
      snapshotRevision: revision,
      approvalId: 'approval',
      approvalSnapshotRevision: revision,
      verificationIssues: [],
    };
    now = new Date('2026-08-29T01:12:00Z');
    const corrected = await service.publishPreliminary({
      ...confirmedPosting,
      posting: { snapshotRevision: revision, location: 'Printed correction board' },
    });
    expect(corrected.protestEndsAt).toBeNull();
    expect(corrected.history[0]).toEqual(original.history[0]);
    expect(corrected.history[1]).toMatchObject({ postedAt: now, protestEndsAt: null });
    now = new Date('2026-08-30T01:00:00Z');
    const status = await service.getStatus('event-1', 'QUALIFICATION');
    expect(status).toMatchObject({ status: 'DEADLINE_REVIEW', canPublishOfficial: false, canRegisterProtest: true });
    await expect(service.publishOfficial(confirmedPosting)).rejects.toThrow(/deadline.*review/i);
    const receipt = await service.registerProtest({ ...confirmedPosting, protestReference: 'P-17' });
    expect(receipt.openProtestReferences).toEqual(['P-17']);
    expect(receipt.protestEndsAt).toBeNull();
  });

  it('starts the deadline at an earlier actual posting while retaining the later recording time', async () => {
    const view = await service.publishPreliminary({
      eventId: 'event-1',
      resultScope: 'QUALIFICATION',
      officialName: 'RTS Officer',
      posting: {
        snapshotRevision: REVISION,
        postedAt: '2026-08-29T00:55:00.000Z',
        location: 'Range scoreboard',
        reference: 'Printed list 17',
      },
    });
    expect(view.protestEndsAt).toEqual(new Date('2026-08-29T01:05:00.000Z'));
    expect(repository.entries[0]).toMatchObject({
      recordedAt: now,
      postingLocation: 'Range scoreboard',
      postingReference: 'Printed list 17',
      postedAt: new Date('2026-08-29T00:55:00.000Z'),
    });
  });

  it.each([
    { snapshotRevision: 'b'.repeat(64), location: 'Board' },
    { snapshotRevision: REVISION, location: 'Board', postedAt: '2026-08-29T01:01:00.000Z' },
    { snapshotRevision: REVISION, location: '  ' },
    { snapshotRevision: REVISION, location: 'Board', postedAt: 'invalid' },
  ])('rejects invalid posting facts without changing the journal: %j', async (posting) => {
    await expect(
      service.publishPreliminary({
        eventId: 'event-1',
        resultScope: 'QUALIFICATION',
        officialName: 'RTS Officer',
        posting,
      }),
    ).rejects.toThrow();
    expect(repository.entries).toEqual([]);
  });

  it('rejects a revision change during asynchronous policy resolution', async () => {
    service = new ResultPublicationService(
      repository,
      { getCurrent: async () => readiness },
      {
        resolve: async () => {
          readiness = { ...readiness, snapshotRevision: 'b'.repeat(64) };
          return { scoreProtestWindowMs: 600_000 };
        },
      },
      { now: () => now },
    );
    await expect(service.publishPreliminary(confirmedPosting)).rejects.toThrow('result list changed');
    expect(repository.entries).toEqual([]);
  });

  it('marks a preliminary publication stale when the result revision changes', async () => {
    await service.publishPreliminary(confirmedPosting);
    readiness = { ...readiness, snapshotRevision: 'b'.repeat(64) };

    const view = await service.getStatus('event-1', 'QUALIFICATION');

    expect(view.publicationCurrent).toBe(false);
    expect(view.issues).toContain('The result list changed after preliminary publication');
  });

  it('publishes official results after the deadline when the same revision is approved', async () => {
    await service.publishPreliminary(confirmedPosting);
    now = new Date('2026-08-29T01:10:00.000Z');
    readiness = {
      ...readiness,
      approvalId: 'approval-1',
      approvalSnapshotRevision: REVISION,
      verificationIssues: [],
    };

    const view = await service.publishOfficial({
      eventId: 'event-1',
      resultScope: 'QUALIFICATION',
      officialName: 'RTS Jury Member',
    });

    expect(view.status).toBe('OFFICIAL');
    expect(view.approvalId).toBe('approval-1');
    expect(view.canRegisterProtest).toBe(false);
  });

  it('keeps an approved preliminary bulletin available while its sole remaining blocker is the unresolved filing', async () => {
    const first = await service.publishPreliminary(confirmedPosting);
    await service.registerProtest({ ...confirmedPosting, protestReference: 'P-17' });
    now = new Date('2026-08-29T01:11:00Z');
    readiness = { ...readiness, approvalId: 'approval', approvalSnapshotRevision: REVISION, verificationIssues: [] };
    const pending = await service.getStatus('event-1', 'QUALIFICATION');
    expect(pending).toMatchObject({
      preliminaryId: first.preliminaryId,
      publicationCurrent: true,
      status: 'PROTEST_PENDING',
      canPublishOfficial: false,
      issues: ['At least one score protest is unresolved'],
    });
    await expect(service.publishOfficial(confirmedPosting)).rejects.toThrow('unresolved');
    const resolved = await service.resolveProtest({
      ...confirmedPosting,
      protestReference: 'P-17',
      resolution: 'Signed ruling recorded',
    });
    expect(resolved.canPublishOfficial).toBe(true);
    expect((await service.publishOfficial(confirmedPosting)).status).toBe('OFFICIAL');
  });

  it('rejects official publication while an independent verification blocker remains', async () => {
    await service.publishPreliminary(confirmedPosting);
    now = new Date('2026-08-29T01:10:00.000Z');
    readiness = {
      ...readiness,
      approvalId: 'approval-1',
      approvalSnapshotRevision: REVISION,
      verificationIssues: ['Irregular shot case is unresolved'],
    };

    await expect(
      service.publishOfficial({
        eventId: 'event-1',
        resultScope: 'QUALIFICATION',
        officialName: 'RTS Jury Member',
      }),
    ).rejects.toThrow('Irregular shot case is unresolved');
    expect(repository.entries.map((entry) => entry.type)).toEqual(['PRELIMINARY_PUBLISHED']);
  });

  it('reports an official publication that no longer matches current results', async () => {
    await service.publishPreliminary(confirmedPosting);
    now = new Date('2026-08-29T01:10:00.000Z');
    readiness = {
      ...readiness,
      approvalId: 'approval-1',
      approvalSnapshotRevision: REVISION,
      verificationIssues: [],
    };
    await service.publishOfficial({
      eventId: 'event-1',
      resultScope: 'QUALIFICATION',
      officialName: 'RTS Jury Member',
    });
    readiness = { ...readiness, snapshotRevision: 'b'.repeat(64) };

    const view = await service.getStatus('event-1', 'QUALIFICATION');

    expect(view.publicationCurrent).toBe(false);
    expect(view.issues).toContain('The current result list no longer matches the official publication');
  });

  it('reports a blocker that is raised after Official publication', async () => {
    await service.publishPreliminary(confirmedPosting);
    now = new Date('2026-08-29T01:10:00.000Z');
    readiness = {
      ...readiness,
      approvalId: 'approval-1',
      approvalSnapshotRevision: REVISION,
      verificationIssues: [],
    };
    await service.publishOfficial({
      eventId: 'event-1',
      resultScope: 'QUALIFICATION',
      officialName: 'RTS Jury Member',
    });
    readiness = { ...readiness, verificationIssues: ['Irregular shot case is unresolved'] };

    const view = await service.getStatus('event-1', 'QUALIFICATION');

    expect(view.publicationCurrent).toBe(false);
    expect(view.issues).toContain('Irregular shot case is unresolved');
  });

  it('reports an Official publication whose RTS approval was replaced for the same revision', async () => {
    await service.publishPreliminary(confirmedPosting);
    now = new Date('2026-08-29T01:10:00.000Z');
    readiness = {
      ...readiness,
      approvalId: 'approval-1',
      approvalSnapshotRevision: REVISION,
      verificationIssues: [],
    };
    await service.publishOfficial({
      eventId: 'event-1',
      resultScope: 'QUALIFICATION',
      officialName: 'RTS Jury Member',
    });
    readiness = { ...readiness, approvalId: 'approval-2' };

    const view = await service.getStatus('event-1', 'QUALIFICATION');

    expect(view.publicationCurrent).toBe(false);
    expect(view.issues).toContain('The current RTS approval no longer matches the official publication');
  });
});
