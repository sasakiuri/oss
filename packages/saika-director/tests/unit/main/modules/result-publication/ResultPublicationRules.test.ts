import { describe, expect, it } from 'vitest';

import { ResultPublication } from '@/main/modules/result-publication/domain/ResultPublication';
import {
  createOfficialPublishedEntry,
  createPreliminaryPublishedEntry,
  createProtestRegisteredEntry,
  createProtestResolvedEntry,
  reconstructResultPublicationEntry,
  type PreliminaryPublishedEntry,
  type ResultPublicationEntry,
} from '@/main/modules/result-publication/domain/ResultPublicationEntry';

const EVENT_ID = 'event-1';
const SCOPE = 'QUALIFICATION' as const;
const REVISION_A = 'a'.repeat(64);
const REVISION_B = 'b'.repeat(64);
const POSTED_AT = new Date('2026-08-29T01:00:00.000Z');
const PROTEST_ENDS_AT = new Date('2026-08-29T01:10:00.000Z');
const minutes = (count: number) => new Date(POSTED_AT.getTime() + count * 60_000);

function posted(snapshotRevision = REVISION_A, protestEndsAt: Date | null = PROTEST_ENDS_AT, postedAt = POSTED_AT) {
  return createPreliminaryPublishedEntry({
    eventId: EVENT_ID,
    resultScope: SCOPE,
    snapshotRevision,
    postedAt,
    protestEndsAt,
    officialName: 'RTS Officer',
  });
}
function protest(preliminary: PreliminaryPublishedEntry, reference: string, registeredAt = minutes(5)) {
  return createProtestRegisteredEntry({
    eventId: EVENT_ID,
    resultScope: SCOPE,
    preliminaryId: preliminary.id,
    protestReference: reference,
    registeredAt,
  });
}
function resolution(preliminary: PreliminaryPublishedEntry, reference: string, resolvedAt = minutes(6)) {
  return createProtestResolvedEntry({
    eventId: EVENT_ID,
    resultScope: SCOPE,
    preliminaryId: preliminary.id,
    protestReference: reference,
    resolution: 'Score confirmed',
    officialName: 'Jury Member',
    resolvedAt,
  });
}
function official(preliminary: PreliminaryPublishedEntry, publishedAt = minutes(15), snapshotRevision?: string) {
  return createOfficialPublishedEntry({
    eventId: EVENT_ID,
    resultScope: SCOPE,
    preliminaryId: preliminary.id,
    snapshotRevision: snapshotRevision ?? preliminary.snapshotRevision,
    approvalId: 'approval-1',
    officialName: 'RTS Jury Member',
    publishedAt,
  });
}
const rulingFields = {
  issuedBy: 'Jury President',
  ruleReference: 'ISSF 6.16.4',
  reason: 'Revised list posted',
  evidenceReference: 'Signed ruling 1',
  recordedBy: 'Clerk',
  recorderActorId: null,
};
function ruling(preliminary: PreliminaryPublishedEntry, protestEndsAt = minutes(40)) {
  return reconstructResultPublicationEntry({
    ...rulingFields,
    id: crypto.randomUUID(),
    type: 'DEADLINE_RULING_RECORDED',
    eventId: EVENT_ID,
    resultScope: SCOPE,
    preliminaryId: preliminary.id,
    protestEndsAt,
    recordedAt: minutes(20),
  });
}
const replay = (entries: ResultPublicationEntry[]) => () => ResultPublication.reconstruct(EVENT_ID, SCOPE, entries);
const journal = (entries: ResultPublicationEntry[]) => ResultPublication.reconstruct(EVENT_ID, SCOPE, entries);

const first = posted();
const revised = posted(REVISION_B, null, minutes(30));

describe('publication journal rules on replay', () => {
  it('checks the posting order on append and replay, including a correction with the same time', () => {
    const previous = journal([first]);
    const backdated = posted(REVISION_B, null, minutes(-1));
    const refusal = 'A revised result list cannot be posted before the previous publication';
    expect(() => previous.with(backdated)).toThrow(refusal);
    expect(replay([first, backdated])).toThrow(refusal);
    const sameTime = posted(REVISION_B, null);
    expect(previous.with(sameTime).stateAt(minutes(1)).preliminaryId).toBe(sameTime.id);
  });

  it('requires the corrected list to be posted even when the signed ruling keeps an earlier deadline', () => {
    const entries = [first, revised, ruling(revised, PROTEST_ENDS_AT)];
    const publication = journal(entries);
    const early = official(revised, minutes(29));
    const refusal = 'Official results cannot be published before the current list is posted';
    expect(() => publication.with(early)).toThrow(refusal);
    expect(replay([...entries, early])).toThrow(refusal);
    expect(() =>
      publication.publishOfficial({
        currentSnapshotRevision: REVISION_B,
        approvalSnapshotRevision: REVISION_B,
        approvalId: 'approval-1',
        officialName: 'RTS Jury Member',
        publishedAt: minutes(29),
      }),
    ).toThrow(refusal);
    const onTime = official(revised, revised.postedAt);
    expect(journal([...entries, onTime]).stateAt(minutes(31))).toMatchObject({
      status: 'OFFICIAL',
      protestEndsAt: PROTEST_ENDS_AT,
      officialPublishedAt: revised.postedAt,
    });
  });

  it.each<[string, ResultPublicationEntry[], string]>([
    [
      'an entry of another event',
      [{ ...first, eventId: 'event-2' }],
      'Publication journal contains an entry for another event or result scope',
    ],
    ['a repeated preliminary entry', [first, first], `Duplicate preliminary entry ${first.id}`],
    [
      'a preliminary list after Official',
      [first, official(first), posted(REVISION_B, null, minutes(30))],
      'Official results cannot be replaced by a preliminary publication',
    ],
    [
      'a revised list with an open protest',
      [first, protest(first, 'P-1'), revised],
      'Resolve all protests before publishing a revised preliminary result list',
    ],
    [
      'the same revision posted again',
      [first, posted(REVISION_A, null, minutes(30))],
      'This result-list revision is already published as preliminary',
    ],
    [
      'an initial posting without a deadline',
      [posted(REVISION_A, null)],
      'The initial posting requires a protest deadline',
    ],
    [
      'an entry of an unknown posting',
      [protest(posted(REVISION_B), 'P-1')],
      'references an unknown preliminary publication',
    ],
    [
      'an entry of a superseded posting',
      [first, revised, protest(first, 'P-1', minutes(31))],
      'does not reference the current preliminary publication',
    ],
    ['a second deadline', [first, ruling(first)], 'This posting already has a deadline'],
    [
      'a protest after Official',
      [first, official(first), protest(first, 'P-1', minutes(16))],
      'Official results no longer accept score protests',
    ],
    [
      'a protest before the posting',
      [first, protest(first, 'P-1', minutes(-1))],
      'A score protest cannot be registered before preliminary results are posted',
    ],
    [
      'a protest at the deadline',
      [first, protest(first, 'P-1', PROTEST_ENDS_AT)],
      'The score protest window has closed',
    ],
    [
      'a repeated protest reference',
      [first, protest(first, 'P-1'), protest(first, 'P-1', minutes(7))],
      'Protest P-1 is already registered',
    ],
    ['a resolution of an unknown protest', [first, resolution(first, 'P-9')], 'Protest P-9 is not registered'],
    [
      'a second resolution',
      [first, protest(first, 'P-1'), resolution(first, 'P-1'), resolution(first, 'P-1', minutes(7))],
      'Protest P-1 is already resolved',
    ],
    [
      'a resolution of an unknown protest after Official',
      [first, official(first), resolution(first, 'P-9', minutes(16))],
      'Protest P-9 is not registered',
    ],
    [
      'a second Official publication',
      [first, official(first), official(first, minutes(16))],
      'Results are already official',
    ],
    [
      'an Official publication of another revision',
      [first, official(first, minutes(15), REVISION_B)],
      'Official publication revision does not match its preliminary publication',
    ],
    [
      'an Official publication of a revised posting without a ruling',
      [first, revised, official(revised, minutes(45))],
      'The revised posting deadline requires review',
    ],
    [
      'an Official publication before the deadline',
      [first, official(first, minutes(9))],
      'The score protest window is still open',
    ],
    [
      'an Official publication with an open protest',
      [first, protest(first, 'P-1'), official(first)],
      'Resolve all protests before publishing official results',
    ],
  ])('refuses %s', (_case, entries, message) => {
    expect(replay(entries)).toThrow(message);
  });

  it('keeps a legacy revised posting Official under the deadline it stored', () => {
    const legacy = posted(REVISION_B, minutes(40), minutes(30));
    expect(replay([first, legacy, official(legacy, minutes(39))])).toThrow('The score protest window is still open');
    expect(journal([first, legacy, official(legacy, minutes(40))]).stateAt(minutes(41))).toMatchObject({
      status: 'OFFICIAL',
      protestEndsAt: minutes(40),
    });
  });
});

describe('publication journal rules on command', () => {
  it('requires a valid clock when checking the filing window', () => {
    const publication = journal([first]);
    expect(() => publication.canRegisterProtest(new Date(NaN))).toThrow('now must be valid');
    expect(publication.canRegisterProtest(POSTED_AT)).toBe(true);
    expect(publication.canRegisterProtest(PROTEST_ENDS_AT)).toBe(false);
  });

  it('keeps the append order for a decision recorded after the clock moved back', () => {
    const registration = protest(first, 'P-1', minutes(5));
    const publication = journal([first, registration]);
    const decision = publication.resolveProtest({
      protestReference: ' P-1 ',
      resolution: 'Score confirmed',
      officialName: 'Jury Member',
      resolvedAt: minutes(4),
    });
    expect(publication.with(decision).stateAt(minutes(6)).openProtestReferences).toEqual([]);
    expect(journal([first, registration, decision]).stateAt(minutes(6)).openProtestReferences).toEqual([]);
    expect(replay([first, decision, registration])).toThrow('Protest P-1 is not registered');
  });

  const preliminaryInput = (overrides: Partial<Parameters<ResultPublication['publishPreliminary']>[0]> = {}) => ({
    snapshotRevision: REVISION_B,
    postedAt: minutes(30),
    protestWindowMs: 600_000,
    officialName: 'RTS Officer',
    ...overrides,
  });
  const officialInput = (overrides: Partial<Parameters<ResultPublication['publishOfficial']>[0]> = {}) => ({
    currentSnapshotRevision: REVISION_A,
    approvalSnapshotRevision: REVISION_A,
    approvalId: 'approval-1',
    officialName: 'RTS Jury Member',
    publishedAt: minutes(15),
    ...overrides,
  });

  it.each<[string, () => unknown, string]>([
    [
      'a non-positive protest window before the Official check',
      () => journal([first, official(first)]).publishPreliminary(preliminaryInput({ protestWindowMs: 0 })),
      'protestWindowMs must be a positive integer',
    ],
    [
      'a preliminary list after Official',
      () => journal([first, official(first)]).publishPreliminary(preliminaryInput()),
      'Official results cannot be replaced by a preliminary publication',
    ],
    [
      'a revised list with an open protest',
      () => journal([first, protest(first, 'P-1')]).publishPreliminary(preliminaryInput()),
      'Resolve all protests before publishing a revised preliminary result list',
    ],
    [
      'the same revision posted again',
      () => journal([first]).publishPreliminary(preliminaryInput({ snapshotRevision: REVISION_A })),
      'This result-list revision is already published as preliminary',
    ],
    [
      'a revised posting before the previous one',
      () => journal([first]).publishPreliminary(preliminaryInput({ postedAt: minutes(-1) })),
      'A revised result list cannot be posted before the previous publication',
    ],
    [
      'a ruling before any posting',
      () =>
        journal([]).recordDeadlineRuling({
          ...rulingFields,
          preliminaryId: first.id,
          protestEndsAt: minutes(40),
          recordedAt: minutes(20),
        }),
      'Publish preliminary results first',
    ],
    [
      'a ruling for another posting',
      () =>
        journal([first, revised]).recordDeadlineRuling({
          ...rulingFields,
          preliminaryId: first.id,
          protestEndsAt: minutes(40),
          recordedAt: minutes(31),
        }),
      'The ruling refers to another posting',
    ],
    [
      'a ruling for a posting with a deadline',
      () =>
        journal([first]).recordDeadlineRuling({
          ...rulingFields,
          preliminaryId: first.id,
          protestEndsAt: minutes(40),
          recordedAt: minutes(20),
        }),
      'This posting already has a deadline',
    ],
    [
      'a protest before any posting',
      () => journal([]).registerProtest({ protestReference: 'P-1', registeredAt: minutes(5) }),
      'Publish preliminary results first',
    ],
    [
      'a protest after Official',
      () => journal([first, official(first)]).registerProtest({ protestReference: 'P-1', registeredAt: minutes(16) }),
      'Official results no longer accept score protests',
    ],
    [
      'a protest before the posting',
      () => journal([first]).registerProtest({ protestReference: 'P-1', registeredAt: minutes(-1) }),
      'A score protest cannot be registered before preliminary results are posted',
    ],
    [
      'a protest at the deadline',
      () => journal([first]).registerProtest({ protestReference: 'P-1', registeredAt: PROTEST_ENDS_AT }),
      'The score protest window has closed',
    ],
    [
      'a repeated protest reference',
      () =>
        journal([first, protest(first, 'P-1')]).registerProtest({
          protestReference: ' P-1 ',
          registeredAt: minutes(7),
        }),
      'Protest P-1 is already registered',
    ],
    [
      'a resolution of an unknown protest after Official',
      () =>
        journal([first, official(first)]).resolveProtest({
          protestReference: 'P-9',
          resolution: 'Score confirmed',
          officialName: 'Jury Member',
          resolvedAt: minutes(16),
        }),
      'Protest P-9 is not registered',
    ],
    [
      'a second resolution',
      () =>
        journal([first, protest(first, 'P-1'), resolution(first, 'P-1')]).resolveProtest({
          protestReference: 'P-1',
          resolution: 'Score confirmed',
          officialName: 'Jury Member',
          resolvedAt: minutes(7),
        }),
      'Protest P-1 is already resolved',
    ],
    [
      'a second Official publication of a changed list',
      () =>
        journal([first, official(first)]).publishOfficial(
          officialInput({ currentSnapshotRevision: REVISION_B, publishedAt: minutes(16) }),
        ),
      'Results are already official',
    ],
    [
      'an Official publication of a revised posting without a ruling',
      () =>
        journal([first, revised]).publishOfficial(
          officialInput({
            currentSnapshotRevision: REVISION_B,
            approvalSnapshotRevision: REVISION_B,
            publishedAt: minutes(45),
          }),
        ),
      'The revised posting deadline requires review',
    ],
    [
      'an Official publication before the deadline',
      () => journal([first]).publishOfficial(officialInput({ publishedAt: minutes(9) })),
      'The score protest window is still open',
    ],
    [
      'an Official publication with an open protest',
      () => journal([first, protest(first, 'P-1')]).publishOfficial(officialInput()),
      'Resolve all protests before publishing official results',
    ],
    [
      'an Official publication of a changed list',
      () => journal([first]).publishOfficial(officialInput({ currentSnapshotRevision: REVISION_B })),
      'The result list changed after the preliminary publication',
    ],
    [
      'an Official publication under an approval of another revision',
      () => journal([first]).publishOfficial(officialInput({ approvalSnapshotRevision: REVISION_B })),
      'The current RTS approval does not cover the preliminary result-list revision',
    ],
  ])('refuses %s', (_case, command, message) => {
    expect(command).toThrow(message);
  });

  it('accepts the same deadline ruling again without a new entry', () => {
    const recorded = ruling(revised);
    const input = { ...rulingFields, preliminaryId: revised.id, protestEndsAt: minutes(40), recordedAt: minutes(25) };
    expect(journal([first, revised, recorded]).recordDeadlineRuling(input)).toBeNull();
    expect(() =>
      journal([first, revised, recorded]).recordDeadlineRuling({ ...input, reason: 'Another reason' }),
    ).toThrow('This posting already has a deadline');
  });

  it('builds entries that replay into the state the command checked', () => {
    let publication = journal([first]);
    const entries: ResultPublicationEntry[] = [first];
    const append = (entry: ResultPublicationEntry | null) => {
      if (!entry) return;
      entries.push(entry);
      publication = journal(entries);
    };
    append(publication.registerProtest({ protestReference: 'P-1', registeredAt: minutes(5) }));
    append(
      publication.resolveProtest({
        protestReference: 'P-1',
        resolution: 'Score confirmed',
        officialName: 'Jury Member',
        resolvedAt: minutes(6),
      }),
    );
    append(publication.publishPreliminary(preliminaryInput()));
    const revisedId = publication.stateAt(minutes(31)).preliminaryId!;
    append(
      publication.recordDeadlineRuling({
        ...rulingFields,
        preliminaryId: revisedId,
        protestEndsAt: minutes(40),
        recordedAt: minutes(31),
      }),
    );
    append(
      publication.publishOfficial(
        officialInput({
          currentSnapshotRevision: REVISION_B,
          approvalSnapshotRevision: REVISION_B,
          publishedAt: minutes(40),
        }),
      ),
    );
    expect(publication.stateAt(minutes(41))).toMatchObject({
      status: 'OFFICIAL',
      snapshotRevision: REVISION_B,
      protestEndsAt: minutes(40),
      openProtestReferences: [],
    });
  });
});
