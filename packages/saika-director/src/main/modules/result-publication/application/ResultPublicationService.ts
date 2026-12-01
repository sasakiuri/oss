import { DomainError, ErrorCatalog } from '@/shared/errors';
import type { ResultScope } from '@/shared/ipc/contracts';
import { OfficialSigningPolicy, type IOfficialSigningPolicy } from '../../official-signing';
import type {
  PublicationRow,
  PublishOfficialResultsPayload,
  PublishPreliminaryResultsPayload,
  RecordDeadlineRulingPayload,
} from '@/shared/ipc/contracts/resultPublication.contract';
import type { IResultPublicationRepository } from '../domain/IResultPublicationRepository';
import { ResultPublication, type ResultPublicationStatus } from '../domain/ResultPublication';
import type { ResultPublicationEntry } from '../domain/ResultPublicationEntry';

import type {
  IResultPublicationPolicyResolver,
  IResultPublicationReadiness,
  PublicationClock,
  ResultPublicationReadiness,
} from './ResultPublicationPorts';

export interface ResultPublicationView {
  readonly eventId: string;
  readonly resultScope: ResultScope;
  readonly status: ResultPublicationStatus;
  readonly preliminaryId: string | null;
  readonly publicationSnapshotRevision: string | null;
  readonly currentSnapshotRevision: string | null;
  readonly publicationCurrent: boolean;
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
    private readonly clock: PublicationClock = { now: () => new Date() },
    private readonly signing: IOfficialSigningPolicy = new OfficialSigningPolicy(),
  ) {}

  async getStatus(eventId: string, resultScope: ResultScope): Promise<ResultPublicationView> {
    const now = this.clock.now();
    const publication = this.load(eventId, resultScope);
    const state = publication.stateAt(now);
    const readiness = await this.readiness.getCurrent(eventId, resultScope);
    const issues = buildOfficialPublicationIssues(state, readiness, now);
    const sameRevision =
      state.snapshotRevision !== null &&
      readiness.snapshotRevision !== null &&
      state.snapshotRevision === readiness.snapshotRevision;
    const officialWorkflowCurrent =
      state.status !== 'OFFICIAL' ||
      (state.approvalId === readiness.approvalId &&
        readiness.approvalSnapshotRevision === readiness.snapshotRevision &&
        readiness.verificationIssues.length === 0);
    return {
      eventId,
      resultScope,
      status: state.status,
      preliminaryId: state.preliminaryId,
      publicationSnapshotRevision: state.snapshotRevision,
      currentSnapshotRevision: readiness.snapshotRevision,
      publicationCurrent: sameRevision && officialWorkflowCurrent,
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

  async publishPreliminary(input: PublishPreliminaryResultsPayload): Promise<ResultPublicationView> {
    if (!input.posting) throw new Error('Confirm the actual posting before starting the protest period');
    const readiness = await this.readiness.getCurrent(input.eventId, input.resultScope);
    if (!readiness.supported) throw new Error(`Result publication is not supported for ${input.resultScope}`);
    if (readiness.resultCount === 0 || readiness.snapshotRevision === null) {
      throw new Error('No result list is available for preliminary publication');
    }
    const policy = await this.policies.resolve(input.eventId, input.resultScope);
    // Re-read after asynchronous policy resolution so a prepared posting cannot silently change revisions.
    const current = await this.readiness.getCurrent(input.eventId, input.resultScope);
    const publication = this.loadForPublication(input);
    if (
      current.snapshotRevision !== readiness.snapshotRevision ||
      input.posting.snapshotRevision !== current.snapshotRevision
    ) {
      throw new Error(
        'The result list changed; reload and confirm the displayed revision before recording its posting',
      );
    }
    const recordedAt = this.clock.now();
    const entry = publication.publishPreliminary({
      snapshotRevision: readiness.snapshotRevision,
      rows: current.rows,
      postedAt: input.posting.postedAt ? new Date(input.posting.postedAt) : recordedAt,
      recordedAt,
      postingLocation: input.posting.location,
      postingReference: input.posting.reference,
      protestWindowMs: policy.scoreProtestWindowMs,
      officialName: input.officialName,
    });
    this.repository.append(entry, String(publication.entries.length));
    return this.getStatus(input.eventId, input.resultScope);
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
    if (entry) this.repository.append(entry, String(publication.entries.length));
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
    this.repository.append(entry, String(publication.entries.length));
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
    this.repository.append(entry, String(publication.entries.length));
    return this.getStatus(input.eventId, input.resultScope);
  }

  async publishOfficial(input: PublishOfficialResultsPayload): Promise<ResultPublicationView> {
    const readiness = await this.readiness.getCurrent(input.eventId, input.resultScope);
    const publication = this.loadForPublication(input);
    if (!readiness.supported) throw new Error(`Result publication is not supported for ${input.resultScope}`);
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
    this.repository.append(entry, String(publication.entries.length));
    return this.getStatus(input.eventId, input.resultScope);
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

function buildOfficialPublicationIssues(
  state: ReturnType<ResultPublication['stateAt']>,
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
