import type { PublicationRow } from '@/shared/ipc/contracts/resultPublication.contract';
import type { ResultScope } from '@/shared/ipc/contracts';
import { requiredText, validDate } from '@/main/domain/guards';
import {
  createOfficialPublishedEntry,
  createPreliminaryPublishedEntry,
  createProtestRegisteredEntry,
  createProtestResolvedEntry,
  reconstructResultPublicationEntry,
  type DeadlineRulingEntry,
  type OfficialPublishedEntry,
  type PreliminaryPublishedEntry,
  type ProtestRegisteredEntry,
  type ResultPublicationEntry,
} from './ResultPublicationEntry';

export type ResultPublicationStatus =
  'DRAFT' | 'PRELIMINARY' | 'DEADLINE_REVIEW' | 'PROTEST_PENDING' | 'PROTEST_CLOSED' | 'OFFICIAL';

interface PublicationCycle {
  readonly preliminary: PreliminaryPublishedEntry;
  readonly deadline: Date | null;
  readonly registeredProtests: ReadonlyMap<string, ProtestRegisteredEntry>;
  readonly resolvedProtests: ReadonlySet<string>;
  readonly official: OfficialPublishedEntry | null;
}

export interface ResultPublicationState {
  readonly eventId: string;
  readonly resultScope: ResultScope;
  readonly status: ResultPublicationStatus;
  readonly preliminaryId: string | null;
  readonly snapshotRevision: string | null;
  readonly postedAt: Date | null;
  readonly protestEndsAt: Date | null;
  readonly openProtestReferences: readonly string[];
  readonly officialPublishedAt: Date | null;
  readonly approvalId: string | null;
}

interface Journal {
  readonly preliminaryIds: ReadonlySet<string>;
  readonly cycle: PublicationCycle | null;
}

/** Pure state machine for one event/result-scope publication journal. */
export class ResultPublication {
  private constructor(
    readonly eventId: string,
    readonly resultScope: ResultScope,
    readonly entries: readonly ResultPublicationEntry[],
    private readonly journal: Journal,
  ) {}

  static empty(eventId: string, resultScope: ResultScope): ResultPublication {
    requiredText(eventId, 'eventId');
    return new ResultPublication(eventId, resultScope, Object.freeze([]), { preliminaryIds: new Set(), cycle: null });
  }

  /** Replays a stored journal by the rules its commands checked, keeping deadlines older journals recorded. */
  static reconstruct(
    eventId: string,
    resultScope: ResultScope,
    entries: readonly ResultPublicationEntry[],
  ): ResultPublication {
    const publication = ResultPublication.empty(eventId, resultScope);
    if (entries.some((entry) => entry.eventId !== eventId || entry.resultScope !== resultScope)) {
      throw new Error('Publication journal contains an entry for another event or result scope');
    }
    const journal = entries.reduce((state, entry) => applyEntry(state, entry, { legacy: true }), publication.journal);
    return new ResultPublication(eventId, resultScope, Object.freeze([...entries]), journal);
  }

  /** The journal with one more entry, applied by the same rules as its command checked. */
  with(entry: ResultPublicationEntry): ResultPublication {
    if (entry.eventId !== this.eventId || entry.resultScope !== this.resultScope) {
      throw new Error('Publication journal contains an entry for another event or result scope');
    }
    const journal = applyEntry(this.journal, entry, { legacy: false });
    return new ResultPublication(this.eventId, this.resultScope, Object.freeze([...this.entries, entry]), journal);
  }

  stateAt(now: Date): ResultPublicationState {
    validDate(now, 'now');
    const cycle = this.journal.cycle;
    if (!cycle) {
      return {
        eventId: this.eventId,
        resultScope: this.resultScope,
        status: 'DRAFT',
        preliminaryId: null,
        snapshotRevision: null,
        postedAt: null,
        protestEndsAt: null,
        openProtestReferences: Object.freeze([]),
        officialPublishedAt: null,
        approvalId: null,
      };
    }

    const openProtests = openProtestReferences(cycle);
    const status: ResultPublicationStatus = cycle.official
      ? 'OFFICIAL'
      : !cycle.deadline
        ? 'DEADLINE_REVIEW'
        : openProtests.length > 0
          ? 'PROTEST_PENDING'
          : now.getTime() >= cycle.deadline.getTime()
            ? 'PROTEST_CLOSED'
            : 'PRELIMINARY';
    return {
      eventId: this.eventId,
      resultScope: this.resultScope,
      status,
      preliminaryId: cycle.preliminary.id,
      snapshotRevision: cycle.preliminary.snapshotRevision,
      postedAt: new Date(cycle.preliminary.postedAt.getTime()),
      protestEndsAt: cycle.deadline ? new Date(cycle.deadline.getTime()) : null,
      openProtestReferences: Object.freeze(openProtests),
      officialPublishedAt: cycle.official ? new Date(cycle.official.recordedAt.getTime()) : null,
      approvalId: cycle.official?.approvalId ?? null,
    };
  }

  canRegisterProtest(now: Date): boolean {
    validDate(now, 'now');
    const { cycle } = this.journal;
    return cycle !== null && protestWindowRefusal(cycle, now) === null;
  }

  publishPreliminary(props: {
    rows?: PublicationRow[];
    snapshotRevision: string;
    postedAt: Date;
    protestWindowMs: number;
    officialName: string;
    recordedAt?: Date;
    postingLocation?: string;
    postingReference?: string;
  }): PreliminaryPublishedEntry {
    validDate(props.postedAt, 'postedAt');
    if (!Number.isInteger(props.protestWindowMs) || props.protestWindowMs <= 0) {
      throw new Error('protestWindowMs must be a positive integer');
    }
    const protestEndsAt = this.journal.cycle ? null : new Date(props.postedAt.getTime() + props.protestWindowMs);
    refuse(
      preliminaryRefusal(this.journal.cycle, {
        snapshotRevision: props.snapshotRevision,
        postedAt: props.postedAt,
        protestEndsAt,
      }),
    );
    return createPreliminaryPublishedEntry({
      eventId: this.eventId,
      resultScope: this.resultScope,
      snapshotRevision: props.snapshotRevision,
      rows: props.rows,
      postedAt: props.postedAt,
      protestEndsAt,
      officialName: props.officialName,
      recordedAt: props.recordedAt,
      postingLocation: props.postingLocation,
      postingReference: props.postingReference,
    });
  }

  recordDeadlineRuling(
    props: Omit<DeadlineRulingEntry, 'type' | 'eventId' | 'resultScope' | 'id'>,
  ): DeadlineRulingEntry | null {
    const cycle = this.requireCurrentCycle();
    if (cycle.preliminary.id !== props.preliminaryId) throw new Error('The ruling refers to another posting');
    const entry = reconstructResultPublicationEntry({
      ...props,
      id: crypto.randomUUID(),
      type: 'DEADLINE_RULING_RECORDED',
      eventId: this.eventId,
      resultScope: this.resultScope,
    });
    const existing = this.entries.find(
      (item): item is DeadlineRulingEntry =>
        item.type === 'DEADLINE_RULING_RECORDED' && item.preliminaryId === entry.preliminaryId,
    );
    if (
      existing &&
      existing.protestEndsAt.getTime() === entry.protestEndsAt.getTime() &&
      existing.issuedBy === entry.issuedBy &&
      existing.evidenceReference === entry.evidenceReference &&
      existing.ruleReference === entry.ruleReference &&
      existing.reason === entry.reason &&
      existing.recordedBy === entry.recordedBy &&
      existing.recorderActorId === entry.recorderActorId
    )
      return null;
    refuse(deadlineRulingRefusal(cycle));
    return entry;
  }

  registerProtest(props: { protestReference: string; registeredAt: Date }): ProtestRegisteredEntry {
    const cycle = this.requireCurrentCycle();
    validDate(props.registeredAt, 'registeredAt');
    refuse(protestRegistrationRefusal(cycle, props.protestReference.trim(), props.registeredAt));
    return createProtestRegisteredEntry({
      eventId: this.eventId,
      resultScope: this.resultScope,
      preliminaryId: cycle.preliminary.id,
      protestReference: props.protestReference,
      registeredAt: props.registeredAt,
    });
  }

  resolveProtest(props: {
    protestReference: string;
    resolution: string;
    officialName: string;
    resolvedAt: Date;
  }): ResultPublicationEntry {
    const cycle = this.requireCurrentCycle();
    const reference = props.protestReference.trim();
    refuse(protestResolutionRefusal(cycle, reference));
    return createProtestResolvedEntry({
      eventId: this.eventId,
      resultScope: this.resultScope,
      preliminaryId: cycle.preliminary.id,
      protestReference: reference,
      resolution: props.resolution,
      officialName: props.officialName,
      resolvedAt: props.resolvedAt,
    });
  }

  publishOfficial(props: {
    currentSnapshotRevision: string;
    approvalSnapshotRevision: string;
    approvalId: string;
    officialName: string;
    publishedAt: Date;
  }): OfficialPublishedEntry {
    const cycle = this.requireCurrentCycle();
    validDate(props.publishedAt, 'publishedAt');
    const snapshotRevision = cycle.preliminary.snapshotRevision;
    refuse(officialPublicationRefusal(cycle, snapshotRevision, props.publishedAt, cycle.deadline));
    if (props.currentSnapshotRevision !== snapshotRevision) {
      throw new Error('The result list changed after the preliminary publication');
    }
    if (props.approvalSnapshotRevision !== snapshotRevision) {
      throw new Error('The current RTS approval does not cover the preliminary result-list revision');
    }
    return createOfficialPublishedEntry({
      eventId: this.eventId,
      resultScope: this.resultScope,
      preliminaryId: cycle.preliminary.id,
      snapshotRevision,
      approvalId: props.approvalId,
      officialName: props.officialName,
      publishedAt: props.publishedAt,
    });
  }

  private requireCurrentCycle(): PublicationCycle {
    if (!this.journal.cycle) throw new Error('Publish preliminary results first');
    return this.journal.cycle;
  }
}

function openProtestReferences(cycle: PublicationCycle): string[] {
  return [...cycle.registeredProtests.keys()].filter((reference) => !cycle.resolvedProtests.has(reference));
}

/** Applies one entry to the journal; a stored or a new entry must satisfy the rule its command checked. */
function applyEntry(journal: Journal, entry: ResultPublicationEntry, { legacy }: { legacy: boolean }): Journal {
  if (entry.type === 'PRELIMINARY_PUBLISHED') {
    if (journal.preliminaryIds.has(entry.id)) throw new Error(`Duplicate preliminary entry ${entry.id}`);
    refuse(preliminaryRefusal(journal.cycle, entry));
    return {
      preliminaryIds: new Set(journal.preliminaryIds).add(entry.id),
      cycle: {
        preliminary: entry,
        // Older journals stored an automatically restarted deadline on revised postings.
        deadline: journal.cycle ? null : entry.protestEndsAt,
        registeredProtests: new Map(),
        resolvedProtests: new Set(),
        official: null,
      },
    };
  }

  const cycle = journal.cycle;
  if (!journal.preliminaryIds.has(entry.preliminaryId)) {
    throw new Error(`Entry ${entry.id} references an unknown preliminary publication`);
  }
  if (cycle?.preliminary.id !== entry.preliminaryId) {
    throw new Error(`Entry ${entry.id} does not reference the current preliminary publication`);
  }
  switch (entry.type) {
    case 'DEADLINE_RULING_RECORDED':
      refuse(deadlineRulingRefusal(cycle));
      return { ...journal, cycle: { ...cycle, deadline: entry.protestEndsAt } };
    case 'PROTEST_REGISTERED':
      refuse(protestRegistrationRefusal(cycle, entry.protestReference, entry.recordedAt));
      return {
        ...journal,
        cycle: { ...cycle, registeredProtests: new Map(cycle.registeredProtests).set(entry.protestReference, entry) },
      };
    case 'PROTEST_RESOLVED':
      refuse(protestResolutionRefusal(cycle, entry.protestReference));
      return {
        ...journal,
        cycle: { ...cycle, resolvedProtests: new Set(cycle.resolvedProtests).add(entry.protestReference) },
      };
    case 'OFFICIAL_PUBLISHED': {
      // Preserve already-issued legacy publications under the deadline recorded at the time.
      const deadline = legacy ? (cycle.deadline ?? cycle.preliminary.protestEndsAt) : cycle.deadline;
      refuse(officialPublicationRefusal(cycle, entry.snapshotRevision, entry.recordedAt, deadline));
      return { ...journal, cycle: { ...cycle, official: entry, deadline } };
    }
  }
}

// The journal rules: a command checks its input and a replay checks the stored entry with the same function.

function refuse(refusal: string | null): void {
  if (refusal) throw new Error(refusal);
}

function preliminaryRefusal(
  cycle: PublicationCycle | null,
  posting: Pick<PreliminaryPublishedEntry, 'snapshotRevision' | 'postedAt' | 'protestEndsAt'>,
): string | null {
  if (cycle?.official) return 'Official results cannot be replaced by a preliminary publication';
  if (cycle && openProtestReferences(cycle).length > 0) {
    return 'Resolve all protests before publishing a revised preliminary result list';
  }
  if (cycle?.preliminary.snapshotRevision === posting.snapshotRevision) {
    return 'This result-list revision is already published as preliminary';
  }
  if (!cycle && !posting.protestEndsAt) return 'The initial posting requires a protest deadline';
  if (cycle && posting.postedAt.getTime() < cycle.preliminary.postedAt.getTime()) {
    return 'A revised result list cannot be posted before the previous publication';
  }
  return null;
}

function deadlineRulingRefusal(cycle: PublicationCycle): string | null {
  return cycle.deadline || cycle.official ? 'This posting already has a deadline' : null;
}

function protestWindowRefusal(cycle: PublicationCycle, registeredAt: Date): string | null {
  if (cycle.official) return 'Official results no longer accept score protests';
  if (registeredAt.getTime() < cycle.preliminary.postedAt.getTime()) {
    return 'A score protest cannot be registered before preliminary results are posted';
  }
  if (cycle.deadline && registeredAt.getTime() >= cycle.deadline.getTime())
    return 'The score protest window has closed';
  return null;
}

function protestRegistrationRefusal(cycle: PublicationCycle, reference: string, registeredAt: Date): string | null {
  const refusal = protestWindowRefusal(cycle, registeredAt);
  if (refusal) return refusal;
  if (cycle.registeredProtests.has(reference)) return `Protest ${reference} is already registered`;
  return null;
}

function protestResolutionRefusal(cycle: PublicationCycle, reference: string): string | null {
  if (!cycle.registeredProtests.has(reference)) return `Protest ${reference} is not registered`;
  if (cycle.resolvedProtests.has(reference)) return `Protest ${reference} is already resolved`;
  if (cycle.official) return 'Official results cannot have an unresolved protest';
  return null;
}

/** The status view lists all holds in order. A journal entry is refused on the first one. */
export function officialProtestHolds(
  state: Pick<ResultPublicationState, 'postedAt' | 'protestEndsAt' | 'openProtestReferences'>,
  now: Date,
) {
  const holds: { issue: string; refusal?: string }[] = [];
  if (!state.protestEndsAt) holds.push({ issue: 'The revised posting deadline requires review' });
  else if (now.getTime() < state.protestEndsAt.getTime())
    holds.push({ issue: 'The score protest window is still open' });
  if (state.postedAt && now.getTime() < state.postedAt.getTime()) {
    holds.push({ issue: 'Official results cannot be published before the current list is posted' });
  }
  if (state.openProtestReferences.length)
    holds.push({
      issue: 'At least one score protest is unresolved',
      refusal: 'Resolve all protests before publishing official results',
    });
  return holds;
}

function officialPublicationRefusal(
  cycle: PublicationCycle,
  snapshotRevision: string,
  publishedAt: Date,
  deadline: Date | null,
): string | null {
  if (cycle.official) return 'Results are already official';
  if (snapshotRevision !== cycle.preliminary.snapshotRevision) {
    return 'Official publication revision does not match its preliminary publication';
  }
  const [hold] = officialProtestHolds(
    {
      postedAt: cycle.preliminary.postedAt,
      protestEndsAt: deadline,
      openProtestReferences: openProtestReferences(cycle),
    },
    publishedAt,
  );
  return hold?.refusal ?? hold?.issue ?? null;
}
