import { readinessSource } from '../../../../helpers/resultListSnapshot';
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
import { DomainError, ErrorCatalog } from '@/shared/errors';
import type {
  IResultPublicationRepository,
  PublicationCommandResult,
} from '@/main/modules/result-publication/domain/IResultPublicationRepository';
import type { ResultPublicationEntry } from '@/main/modules/result-publication/domain/ResultPublicationEntry';
import { manualSigning } from '../../../../helpers/officialSigning';

const REVISION = 'a'.repeat(64);
const confirmedPosting = {
  eventId: 'event-1',
  resultScope: 'QUALIFICATION' as const,
  officialName: 'RTS Officer',
  expectedPublicationRevision: '0',
  posting: { snapshotRevision: REVISION, location: 'Main board' },
};

class MemoryRepository implements IResultPublicationRepository {
  readonly entries: ResultPublicationEntry[] = [];

  private readonly commands = new Map<
    string,
    { command: PublicationCommandResult; history: ResultPublicationEntry[] }
  >();

  findCommand(key: string, digest: string) {
    const found = this.commands.get(key);
    if (found && found.command.digest !== digest) throw DomainError.from(ErrorCatalog.PUBLICATION.COMMAND_MISMATCH);
    return found ?? null;
  }

  append(entry: ResultPublicationEntry, expected: string, command?: PublicationCommandResult): void {
    const history = this.findByEvent(entry.eventId, entry.resultScope);
    if (String(history.length) !== expected) throw DomainError.from(ErrorCatalog.PUBLICATION.REVISION_CONFLICT);
    this.entries.push(entry);
    if (command) this.commands.set(command.key, { command, history: [...history, entry] });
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
      rows: [],
      resultCount: 8,
      snapshotRevision: REVISION,
      approvalId: null,
      approvalSnapshotRevision: null,
      verificationIssues: ['A current approval is required'],
    };
    const readinessPort: IResultPublicationReadiness = { getCurrent: () => readiness };
    const policyPort: IResultPublicationPolicyResolver = {
      resolve: () => ({ scoreProtestWindowMs: 600_000 }),
    };
    const clock: PublicationClock = { now: () => new Date(now.getTime()) };
    service = new ResultPublicationService(
      repository,
      readinessSource(readinessPort),
      policyPort,
      manualSigning(),
      clock,
    );
  });

  it.each(['publishPreliminary', 'publishOfficial'] as const)(
    'refuses to %s a Final result list, which is declared instead',
    async (operation) => {
      readiness = { ...readiness, approvalId: 'approval', approvalSnapshotRevision: REVISION, verificationIssues: [] };
      const input = { ...confirmedPosting, resultScope: 'FINAL' } as unknown as typeof confirmedPosting;
      await expect(service[operation](input)).rejects.toThrow('A Final result list is declared, not published');
      expect(repository.entries).toEqual([]);
    },
  );

  it('refuses a publication once the profile becomes ineligible and preserves the recorded edition', async () => {
    const notice = await service.publishPreliminary(confirmedPosting);
    const issue = 'Reference results only for the unverified profile';
    readiness = { ...readiness, supported: false, verificationIssues: [issue] };
    const next = { ...confirmedPosting, expectedPublicationRevision: String(notice.history.length) };
    await expect(service.publishPreliminary(next)).rejects.toThrow(issue);
    await expect(service.publishOfficial(next)).rejects.toThrow(issue);
    const status = service.getStatus(next.eventId, next.resultScope);
    expect(status.publicationCurrent).toBe(false);
    expect(status.issues).toContain(issue);
    expect(status.history).toEqual(notice.history);
  });

  it('preserves the prior posting and holds both new publication requests for an undecoded original', async () => {
    const first = await service.publishPreliminary(confirmedPosting);
    const message = 'Awaiting interpretation of original 2';
    readiness = { ...readiness, preliminaryHolds: [message], verificationIssues: [message] };
    const next = { ...confirmedPosting, expectedPublicationRevision: String(first.history.length) };
    await expect(service.publishPreliminary(next)).rejects.toThrow(message);
    await expect(service.publishOfficial(next)).rejects.toThrow(message);
    const status = await service.getStatus(next.eventId, next.resultScope);
    expect(status.publicationCurrent).toBe(false);
    expect(status.history).toEqual(first.history);
  });

  it('arbitrates concurrent candidates with distinct result lists and permits a reviewed correction', async () => {
    const otherRevision = 'b'.repeat(64);
    const other = new ResultPublicationService(
      repository,
      readinessSource({ getCurrent: () => ({ ...readiness, snapshotRevision: otherRevision }) }),
      { resolve: () => ({ scoreProtestWindowMs: 600_000 }) },
      manualSigning(),
      { now: () => now },
    );
    const competing = {
      ...confirmedPosting,
      officialName: 'Second clerk',
      posting: { snapshotRevision: otherRevision, location: 'Board B' },
    };
    const outcomes = await Promise.allSettled([
      service.publishPreliminary(confirmedPosting),
      other.publishPreliminary(competing),
    ]);
    expect(outcomes.map((outcome) => outcome.status)).toEqual(['fulfilled', 'rejected']);
    expect(outcomes[1]).toMatchObject({ reason: { code: 'PUBLICATION_001' } });
    const reviewed = await other.getStatus(competing.eventId, competing.resultScope);
    expect(reviewed.history).toHaveLength(1);
    expect(reviewed.history[0]).toMatchObject({ snapshotRevision: REVISION, officialName: 'RTS Officer' });
    await expect(other.publishPreliminary(competing)).rejects.toMatchObject({ code: 'PUBLICATION_001' });
    const revised = await other.publishPreliminary({
      ...competing,
      expectedPublicationRevision: String(reviewed.history.length),
    });
    expect(revised.history).toHaveLength(2);
    expect(revised.history[0]).toEqual(reviewed.history[0]);
    expect(revised.history[1]).toMatchObject({ snapshotRevision: otherRevision, officialName: 'Second clerk' });
  });

  it('returns the original successful posting after a correction without changing current review', async () => {
    const input = { ...confirmedPosting, commandId: crypto.randomUUID() };
    const first = await service.publishPreliminary(input);
    now = new Date('2026-08-31T01:00:00Z');
    readiness = { ...readiness, snapshotRevision: 'b'.repeat(64), verificationIssues: ['Correction under review'] };
    const before = await service.getStatus(input.eventId, input.resultScope);
    expect(before.publicationCurrent).toBe(false);
    expect(await service.publishPreliminary(input)).toEqual(first);
    await expect(service.publishPreliminary({ ...input, officialName: 'Different clerk' })).rejects.toThrow(
      /command ID/i,
    );
    expect(await service.getStatus(input.eventId, input.resultScope)).toEqual(before);
  });

  it('converges simultaneous deliveries, and binds an explicit ID to its actor, operation and posting facts', async () => {
    const input = { ...confirmedPosting, commandId: crypto.randomUUID() };
    const [a, b] = await Promise.all([
      service.publishPreliminary(input, 'alpha'),
      service.publishPreliminary(input, 'alpha'),
    ]);
    expect(b).toEqual(a);
    expect(repository.entries).toHaveLength(1);
    for (const changed of [
      { ...input, eventId: 'other' },
      { ...input, expectedPublicationRevision: '1' },
      { ...input, posting: { ...input.posting, reference: 'another paper' } },
    ])
      await expect(service.publishPreliminary(changed, 'alpha')).rejects.toMatchObject({ code: 'PUBLICATION_002' });
    await expect(service.publishPreliminary(input, 'beta')).rejects.toMatchObject({ code: 'PUBLICATION_002' });
    await expect(service.publishOfficial(input, 'alpha')).rejects.toMatchObject({ code: 'PUBLICATION_002' });
    expect(repository.entries).toHaveLength(1);
  });

  it('replays an official success without reissuing it when the approval is later withdrawn', async () => {
    await service.publishPreliminary(confirmedPosting);
    now = new Date('2026-09-01T01:00:00Z');
    const input = { ...confirmedPosting, expectedPublicationRevision: '1', commandId: crypto.randomUUID() };
    await expect(service.publishOfficial(input)).rejects.toThrow(/approval/);
    readiness = { ...readiness, approvalId: 'approval', approvalSnapshotRevision: REVISION, verificationIssues: [] };
    const official = await service.publishOfficial(input);
    readiness = {
      ...readiness,
      approvalId: null,
      approvalSnapshotRevision: null,
      verificationIssues: ['Review requested'],
    };
    expect(await service.publishOfficial(input)).toEqual(official);
    expect(service.getStatus(input.eventId, input.resultScope)).toMatchObject({
      publicationCurrent: false,
    });
    expect(repository.entries).toHaveLength(2);
  });

  it('requires a canonical publication counter for both commands', () => {
    const input = { ...confirmedPosting, eventId: crypto.randomUUID() };
    for (const command of [
      resultPublicationContract.procedures.publishPreliminary,
      resultPublicationContract.procedures.publishOfficial,
    ]) {
      for (const value of [undefined, 0, '-1', '00', '9223372036854775808']) {
        expect(command.input.safeParse({ ...input, expectedPublicationRevision: value }).success).toBe(false);
      }
      expect(command.input.safeParse({ ...input, expectedPublicationRevision: '9223372036854775807' }).success).toBe(
        true,
      );
    }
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
      expectedPublicationRevision: '0',
      officialName: 'Clerk',
      posting: { snapshotRevision: REVISION, location: 'Main board' },
    };
    const first = await service.publishPreliminary(input);
    now = new Date('2026-08-29T01:04:00Z');
    await expect(
      service.publishPreliminary({ ...input, expectedPublicationRevision: String(first.history.length) }),
    ).rejects.toThrow('already published');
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
        expectedPublicationRevision: String(first.history.length),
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
      // A clock correction can put the desk after the old cutoff but before the revised posting.
      now = new Date('2026-08-29T01:11:00Z');
      const early = service.getStatus(first.eventId, first.resultScope);
      expect(early.canPublishOfficial).toBe(false);
      expect(early.issues).toContain('Official results cannot be published before the current list is posted');
      await expect(
        service.publishOfficial({
          ...confirmedPosting,
          expectedPublicationRevision: String(reviewed.history.length),
        }),
      ).rejects.toThrow('before the current list is posted');
      expect(repository.entries).toEqual(reviewed.history);
      now = new Date('2026-08-29T01:40:00Z');
      expect(
        (
          await service.publishOfficial({
            ...confirmedPosting,
            expectedPublicationRevision: String(reviewed.history.length),
          })
        ).status,
      ).toBe('OFFICIAL');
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
      expectedPublicationRevision: String(original.history.length),
      posting: { snapshotRevision: revision, location: 'Printed correction board' },
    });
    expect(corrected.protestEndsAt).toBeNull();
    expect(corrected.history[0]).toEqual(original.history[0]);
    expect(corrected.history[1]).toMatchObject({ postedAt: now, protestEndsAt: null });
    now = new Date('2026-08-30T01:00:00Z');
    const status = await service.getStatus('event-1', 'QUALIFICATION');
    expect(status).toMatchObject({ status: 'DEADLINE_REVIEW', canPublishOfficial: false, canRegisterProtest: true });
    await expect(
      service.publishOfficial({ ...confirmedPosting, expectedPublicationRevision: String(status.history.length) }),
    ).rejects.toThrow(/deadline.*review/i);
    const receipt = await service.registerProtest({ ...confirmedPosting, protestReference: 'P-17' });
    expect(receipt.openProtestReferences).toEqual(['P-17']);
    expect(receipt.protestEndsAt).toBeNull();
    expect(receipt.issues).toEqual([
      'The revised posting deadline requires review',
      'At least one score protest is unresolved',
    ]);
  });

  it('disables protest registration when the clock moves behind the posting', async () => {
    const posted = new Date(now.getTime());
    const initial = await service.publishPreliminary(confirmedPosting);
    expect(initial.canRegisterProtest).toBe(true);
    now = new Date(posted.getTime() - 1);
    await expect(service.registerProtest({ ...confirmedPosting, protestReference: 'P-17' })).rejects.toThrow(
      'A score protest cannot be registered before preliminary results are posted',
    );
    expect(service.getStatus(confirmedPosting.eventId, 'QUALIFICATION').canRegisterProtest).toBe(false);
    now = posted;
    expect(service.getStatus(confirmedPosting.eventId, 'QUALIFICATION').canRegisterProtest).toBe(true);
  });

  it('starts the deadline at an earlier actual posting while retaining the later recording time', async () => {
    const view = await service.publishPreliminary({
      eventId: 'event-1',
      resultScope: 'QUALIFICATION',
      expectedPublicationRevision: '0',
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
        expectedPublicationRevision: '0',
        officialName: 'RTS Officer',
        posting,
      }),
    ).rejects.toThrow();
    expect(repository.entries).toEqual([]);
  });

  it('rejects a posting confirmed for another revision of the result list', async () => {
    readiness = { ...readiness, snapshotRevision: 'b'.repeat(64) };
    await expect(service.publishPreliminary(confirmedPosting)).rejects.toThrow('result list changed');
    expect(repository.entries).toEqual([]);
  });

  it('keeps a preliminary posting current while it awaits its RTS approval', async () => {
    await service.publishPreliminary(confirmedPosting);

    const view = await service.getStatus('event-1', 'QUALIFICATION');

    expect(readiness.approvalId).toBeNull();
    expect(view).toMatchObject({ status: 'PRELIMINARY', publicationCurrent: true });
  });

  it('marks a preliminary publication stale when the result revision changes', async () => {
    await service.publishPreliminary(confirmedPosting);
    readiness = { ...readiness, snapshotRevision: 'b'.repeat(64) };

    const view = await service.getStatus('event-1', 'QUALIFICATION');

    expect(view.publicationCurrent).toBe(false);
    expect(view.issues).toContain('The result list changed after preliminary publication');
  });

  it('records one official bulletin when two clerks confirm the same preliminary journal', async () => {
    const posted = await service.publishPreliminary(confirmedPosting);
    now = new Date('2026-08-29T02:00:00Z');
    readiness = { ...readiness, approvalId: 'approval', approvalSnapshotRevision: REVISION, verificationIssues: [] };
    const commands = ['First clerk', 'Second clerk'].map((officialName) =>
      service.publishOfficial({
        ...confirmedPosting,
        officialName,
        expectedPublicationRevision: String(posted.history.length),
      }),
    );
    const [first, second] = await Promise.allSettled(commands);
    expect(first).toMatchObject({ status: 'fulfilled', value: { status: 'OFFICIAL' } });
    expect(second).toMatchObject({ status: 'rejected', reason: { code: 'PUBLICATION_001' } });
    expect(repository.entries).toHaveLength(2);
    expect(repository.entries[1]).toMatchObject({ type: 'OFFICIAL_PUBLISHED', officialName: 'First clerk' });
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
      expectedPublicationRevision: '1',
      officialName: 'RTS Jury Member',
    });

    expect(view.status).toBe('OFFICIAL');
    expect(view.approvalId).toBe('approval-1');
    expect(view.canRegisterProtest).toBe(false);
  });

  it('lists the open window before unresolved protests and drops only the time hold at the deadline', async () => {
    const first = await service.publishPreliminary(confirmedPosting);
    readiness = { ...readiness, approvalId: 'approval', approvalSnapshotRevision: REVISION, verificationIssues: [] };
    const filed = await service.registerProtest({ ...confirmedPosting, protestReference: 'P-17' });
    expect(filed.issues).toEqual([
      'The score protest window is still open',
      'At least one score protest is unresolved',
    ]);
    now = new Date(first.protestEndsAt!.getTime());
    expect((await service.getStatus('event-1', 'QUALIFICATION')).issues).toEqual([
      'At least one score protest is unresolved',
    ]);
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
    await expect(
      service.publishOfficial({ ...confirmedPosting, expectedPublicationRevision: String(pending.history.length) }),
    ).rejects.toThrow('unresolved');
    const resolved = await service.resolveProtest({
      ...confirmedPosting,
      protestReference: 'P-17',
      resolution: 'Signed ruling recorded',
    });
    expect(resolved.canPublishOfficial).toBe(true);
    expect(
      (
        await service.publishOfficial({
          ...confirmedPosting,
          expectedPublicationRevision: String(resolved.history.length),
        })
      ).status,
    ).toBe('OFFICIAL');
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
        expectedPublicationRevision: '1',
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
      expectedPublicationRevision: '1',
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
      expectedPublicationRevision: '1',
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
      expectedPublicationRevision: '1',
      officialName: 'RTS Jury Member',
    });
    readiness = { ...readiness, approvalId: 'approval-2' };

    const view = await service.getStatus('event-1', 'QUALIFICATION');

    expect(view.publicationCurrent).toBe(false);
    expect(view.issues).toContain('The current RTS approval no longer matches the official publication');
  });
});
