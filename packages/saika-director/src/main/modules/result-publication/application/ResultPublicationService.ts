import { directRead, type ReadTransaction } from './ResultPublicationPorts';
import { sha256Json } from '@/main/domain/sha256Json';
import { toPublicationSummary } from './ResultPublicationDto';
import { DomainError, ErrorCatalog } from '@/shared/errors';
import type { ResultScope } from '@/shared/ipc/contracts';
import type { IOfficialSigningPolicy } from '../../official-signing';
import type {
  PublicationRow,
  PublishOfficialResultsPayload,
  PublishPreliminaryResultsPayload,
  RecordDeadlineRulingPayload,
} from '@/shared/ipc/contracts/resultPublication.contract';
import type { IResultPublicationRepository, PublicationCommandResult } from '../domain/IResultPublicationRepository';
import {
  ResultPublication,
  type ResultPublicationState,
  type ResultPublicationStatus,
} from '../domain/ResultPublication';
import type { ResultPublicationEntry } from '../domain/ResultPublicationEntry';

import { officialListState, type OfficialRecord } from './OfficialResultLists';
import type {
  IResultPublicationPolicyResolver,
  IResultPublicationReadiness,
  PublicationClock,
  ResultPublicationReadiness,
} from './ResultPublicationPorts';

type PublicationCommandIdentity = Pick<PublicationCommandResult, 'key' | 'digest'>;

export interface ResultPublicationView {
  readonly eventId: string;
  readonly resultScope: ResultScope;
  readonly status: ResultPublicationStatus;
  readonly preliminaryId: string | null;
  readonly publicationSnapshotRevision: string | null;
  readonly currentSnapshotRevision: string | null;
  readonly publicationCurrent: boolean;
  readonly referenceOnly?: true;
  readonly postedAt: Date | null;
  readonly protestEndsAt: Date | null;
  readonly openProtestReferences: readonly string[];
  readonly officialPublishedAt: Date | null;
  readonly approvalId: string | null;
  readonly canRegisterProtest: boolean;
  readonly canPublishOfficial: boolean;
  readonly issues: readonly string[];
  readonly currentRows: PublicationRow[];
  readonly history: readonly ResultPublicationEntry[];
}

export class ResultPublicationService {
  constructor(
    private readonly repository: IResultPublicationRepository,
    private readonly readiness: IResultPublicationReadiness,
    private readonly policies: IResultPublicationPolicyResolver,
    private readonly signing: IOfficialSigningPolicy,
    private readonly clock: PublicationClock = { now: () => new Date() },
    private readonly readTransaction: ReadTransaction = directRead,
  ) {}

  getStatus(eventId: string, resultScope: ResultScope): ResultPublicationView {
    return this.readTransaction(() => {
      const now = this.clock.now();
      const publication = this.load(eventId, resultScope);
      const readiness = this.readiness.getCurrent(eventId, resultScope);
      return this.describe(publication, readiness, now);
    });
  }

  /** The publication status against a readiness the caller has read, for one consistent view of the list. */
  statusWith(eventId: string, resultScope: ResultScope, readiness: ResultPublicationReadiness): ResultPublicationView {
    return this.describe(this.load(eventId, resultScope), readiness, this.clock.now());
  }

  private describe(
    publication: ResultPublication,
    readiness: ResultPublicationReadiness,
    now: Date,
  ): ResultPublicationView {
    const { eventId, resultScope } = publication;
    const state = publication.stateAt(now);
    const issues = buildOfficialPublicationIssues(state, readiness, now);
    const publicationCurrent =
      state.status === 'OFFICIAL'
        ? officialListState(officialRecordOf(state), readiness).current
        : state.snapshotRevision !== null &&
          state.snapshotRevision === readiness.snapshotRevision &&
          readiness.supported &&
          !readiness.preliminaryHolds?.length;
    return {
      eventId,
      resultScope,
      status: state.status,
      preliminaryId: state.preliminaryId,
      publicationSnapshotRevision: state.snapshotRevision,
      currentSnapshotRevision: readiness.snapshotRevision,
      publicationCurrent,
      ...(!readiness.supported && { referenceOnly: true as const }),
      postedAt: state.postedAt,
      protestEndsAt: state.protestEndsAt,
      openProtestReferences: state.openProtestReferences,
      officialPublishedAt: state.officialPublishedAt,
      approvalId: state.approvalId,
      canRegisterProtest:
        state.preliminaryId !== null &&
        state.status !== 'OFFICIAL' &&
        (state.status === 'DEADLINE_REVIEW' ||
          (state.protestEndsAt !== null && now.getTime() < state.protestEndsAt.getTime())),
      canPublishOfficial: state.status !== 'OFFICIAL' && issues.length === 0,
      issues,
      currentRows: readiness.rows,
      history: publication.entries,
    };
  }

  async publishPreliminary(
    input: PublishPreliminaryResultsPayload,
    actorId: string | null = null,
  ): Promise<ResultPublicationView> {
    if (!input.posting) throw new Error('Confirm the actual posting before starting the protest period');
    return this.runPublication(input, actorId, 'PRELIMINARY', async (command) => {
      const readiness = this.readiness.getCurrent(input.eventId, input.resultScope);
      assertPublicationSupported(readiness, input.resultScope);
      if (readiness.resultCount === 0 || readiness.snapshotRevision === null) {
        throw new Error('No result list is available for preliminary publication');
      }
      const policy = this.policies.resolve(input.eventId, input.resultScope);
      const publication = this.loadForPublication(input);
      if (input.posting.snapshotRevision !== readiness.snapshotRevision) {
        throw new Error(
          'The result list changed; reload and confirm the displayed revision before recording its posting',
        );
      }
      const recordedAt = this.clock.now();
      const entry = publication.publishPreliminary({
        snapshotRevision: readiness.snapshotRevision,
        rows: readiness.rows,
        postedAt: input.posting.postedAt ? new Date(input.posting.postedAt) : recordedAt,
        recordedAt,
        postingLocation: input.posting.location,
        postingReference: input.posting.reference,
        protestWindowMs: policy.scoreProtestWindowMs,
        officialName: input.officialName,
      });
      return this.commitPublication(command, publication, entry, readiness);
    });
  }

  async recordDeadlineRuling(input: RecordDeadlineRulingPayload): Promise<ResultPublicationView> {
    const proof = this.signing.authorize({
      method: 'EXTERNAL',
      officialName: input.issuedBy,
      recordedBy: input.recordedBy,
      evidenceReference: input.evidenceReference,
    });
    const publication = this.load(input.eventId, input.resultScope);
    const entry = publication.recordDeadlineRuling({
      ...input,
      recordedBy: proof.recordedBy,
      recorderActorId: proof.actorId,
      protestEndsAt: new Date(input.protestEndsAt),
      recordedAt: this.clock.now(),
    });
    if (entry) this.commit(publication.with(entry));
    return this.getStatus(input.eventId, input.resultScope);
  }

  async registerProtest(input: {
    eventId: string;
    resultScope: ResultScope;
    protestReference: string;
  }): Promise<ResultPublicationView> {
    const publication = this.load(input.eventId, input.resultScope);
    const entry = publication.registerProtest({
      protestReference: input.protestReference,
      registeredAt: this.clock.now(),
    });
    this.commit(publication.with(entry));
    return this.getStatus(input.eventId, input.resultScope);
  }

  async resolveProtest(input: {
    eventId: string;
    resultScope: ResultScope;
    protestReference: string;
    resolution: string;
    officialName: string;
  }): Promise<ResultPublicationView> {
    const publication = this.load(input.eventId, input.resultScope);
    const entry = publication.resolveProtest({
      protestReference: input.protestReference,
      resolution: input.resolution,
      officialName: input.officialName,
      resolvedAt: this.clock.now(),
    });
    this.commit(publication.with(entry));
    return this.getStatus(input.eventId, input.resultScope);
  }

  async publishOfficial(
    input: PublishOfficialResultsPayload,
    actorId: string | null = null,
  ): Promise<ResultPublicationView> {
    return this.runPublication(input, actorId, 'OFFICIAL', async (command) => {
      const readiness = this.readiness.getCurrent(input.eventId, input.resultScope);
      const publication = this.loadForPublication(input);
      assertPublicationSupported(readiness, input.resultScope);
      if (!readiness.snapshotRevision) throw new Error('No current result-list revision is available');
      if (!readiness.approvalId || !readiness.approvalSnapshotRevision) {
        throw new Error('A current RTS result-list approval is required');
      }
      const publishedAt = this.clock.now();
      const issues = buildOfficialPublicationIssues(publication.stateAt(publishedAt), readiness, publishedAt);
      if (issues.length > 0) {
        throw new Error(`Official results cannot be published: ${issues.join('; ')}`);
      }
      const entry = publication.publishOfficial({
        currentSnapshotRevision: readiness.snapshotRevision,
        approvalSnapshotRevision: readiness.approvalSnapshotRevision,
        approvalId: readiness.approvalId,
        officialName: input.officialName,
        publishedAt,
      });
      return this.commitPublication(command, publication, entry, readiness);
    });
  }

  private async runPublication(
    input: PublishOfficialResultsPayload | PublishPreliminaryResultsPayload,
    actorId: string | null,
    kind: 'PRELIMINARY' | 'OFFICIAL',
    record: (command: PublicationCommandIdentity) => Promise<ResultPublicationView>,
  ): Promise<ResultPublicationView> {
    if ((input.resultScope as ResultScope) !== 'QUALIFICATION') {
      throw new Error('A Final result list is declared, not published; use RESULTS ARE FINAL');
    }
    const posting = kind === 'PRELIMINARY' && 'posting' in input ? input.posting : null;
    const digest = sha256Json([
      kind,
      actorId,
      input.eventId,
      input.resultScope,
      input.expectedPublicationRevision,
      input.officialName,
      posting?.snapshotRevision,
      posting?.location,
      posting?.reference,
      posting?.postedAt,
    ]);
    // Requests predating explicit IDs can still be identified by their full reviewed intent.
    const key = input.commandId ?? digest;
    const original = this.readCommand(key, digest);
    if (original) return original;
    try {
      return await record({ key, digest });
    } catch (error) {
      // Another writer may have committed this request while the office was checking the candidate.
      const raced = this.readCommand(key, digest);
      if (raced) return raced;
      throw error;
    }
  }

  private commitPublication(
    command: PublicationCommandIdentity,
    publication: ResultPublication,
    entry: ResultPublicationEntry,
    readiness: ResultPublicationReadiness,
  ): ResultPublicationView {
    const committed = publication.with(entry);
    const result = this.describe(committed, readiness, entry.recordedAt);
    this.commit(committed, {
      ...command,
      summary: toPublicationSummary(result),
      ...(entry.type === 'OFFICIAL_PUBLISHED' ? { officialRows: result.currentRows } : {}),
    });
    return result;
  }

  /** Stores the entry by which the domain extended the loaded journal, against that journal's revision. */
  private commit(committed: ResultPublication, command?: PublicationCommandResult): void {
    const entry = committed.entries.at(-1);
    if (!entry) throw new Error('No publication entry to store');
    this.repository.append(entry, String(committed.entries.length - 1), command);
  }

  private readCommand(key: string, digest: string): ResultPublicationView | null {
    const saved = this.repository.findCommand(key, digest);
    if (!saved) return null;
    const { command, history } = saved;
    const entry = history[history.length - 1];
    const rows = entry?.type === 'PRELIMINARY_PUBLISHED' ? entry.rows : command.officialRows;
    if (!rows || command.summary.publicationRevision !== String(history.length)) {
      throw new Error('Invalid stored publication command result');
    }
    const {
      publicationRevision: _revision,
      postedAt,
      protestEndsAt,
      officialPublishedAt,
      ...summary
    } = command.summary;
    return {
      ...summary,
      currentRows: rows,
      history,
      postedAt: postedAt ? new Date(postedAt) : null,
      protestEndsAt: protestEndsAt ? new Date(protestEndsAt) : null,
      officialPublishedAt: officialPublishedAt ? new Date(officialPublishedAt) : null,
    };
  }

  private loadForPublication(input: PublishOfficialResultsPayload): ResultPublication {
    const publication = this.load(input.eventId, input.resultScope);
    if (String(publication.entries.length) !== input.expectedPublicationRevision) {
      throw DomainError.from(ErrorCatalog.PUBLICATION.REVISION_CONFLICT);
    }
    return publication;
  }

  private load(eventId: string, resultScope: ResultScope): ResultPublication {
    return ResultPublication.reconstruct(eventId, resultScope, this.repository.findByEvent(eventId, resultScope));
  }
}

function officialRecordOf(state: ResultPublicationState): OfficialRecord | null {
  return state.status === 'OFFICIAL' && state.snapshotRevision !== null && state.approvalId !== null
    ? { snapshotRevision: state.snapshotRevision, approvalId: state.approvalId }
    : null;
}

function assertPublicationSupported(readiness: ResultPublicationReadiness, scope: ResultScope): void {
  if (readiness.preliminaryHolds?.length) throw new Error(readiness.preliminaryHolds.join('; '));
  if (!readiness.supported) {
    throw new Error(readiness.verificationIssues[0] ?? `Result publication is not supported for ${scope}`);
  }
}

function buildOfficialPublicationIssues(
  state: ResultPublicationState,
  readiness: ResultPublicationReadiness,
  now: Date,
): string[] {
  if (state.status === 'OFFICIAL') {
    const issues: string[] = [];
    if (
      state.snapshotRevision !== null &&
      readiness.snapshotRevision !== null &&
      state.snapshotRevision !== readiness.snapshotRevision
    ) {
      issues.push('The current result list no longer matches the official publication');
    }
    if (state.approvalId !== readiness.approvalId) {
      issues.push('The current RTS approval no longer matches the official publication');
    }
    if (
      readiness.snapshotRevision !== null &&
      readiness.approvalSnapshotRevision !== null &&
      readiness.approvalSnapshotRevision !== readiness.snapshotRevision
    ) {
      issues.push('The current RTS approval covers another result-list revision');
    }
    return [...new Set([...issues, ...readiness.verificationIssues])];
  }
  const issues: string[] = [];
  if (!readiness.supported) issues.push('This result scope does not yet support official publication');
  if (readiness.resultCount === 0 || readiness.snapshotRevision === null)
    issues.push('No current result list is available');
  if (state.preliminaryId === null || state.snapshotRevision === null)
    issues.push('Preliminary results have not been published');
  if (
    state.snapshotRevision !== null &&
    readiness.snapshotRevision !== null &&
    state.snapshotRevision !== readiness.snapshotRevision
  ) {
    issues.push('The result list changed after preliminary publication');
  }
  if (state.status === 'DEADLINE_REVIEW') issues.push('The revised posting deadline requires review');
  if (state.protestEndsAt !== null && now.getTime() < state.protestEndsAt.getTime()) {
    issues.push('The score protest window is still open');
  }
  if (state.openProtestReferences.length > 0) issues.push('At least one score protest is unresolved');
  if (readiness.approvalId === null || readiness.approvalSnapshotRevision === null) {
    issues.push('A current RTS result-list approval is required');
  } else if (state.snapshotRevision !== null && readiness.approvalSnapshotRevision !== state.snapshotRevision) {
    issues.push('The current RTS approval covers another result-list revision');
  }
  return [...new Set([...issues, ...readiness.verificationIssues])];
}
