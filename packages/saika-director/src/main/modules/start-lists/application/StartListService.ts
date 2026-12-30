import type {
  IChampionshipRecordReader,
  IFiringPointAssignmentRepository,
  IParticipantRepository,
} from '@/main/modules/championship';
import type {
  CreateStartListVersionPayload,
  DistributeStartListPayload,
  StartListApprovalPayload,
  StartListDistributionChannelDto,
  StartListEntryDto,
  StartListRowDto,
  StartListVersionDto,
} from '@/shared/ipc/contracts';

import type {
  IStartListRepository,
  StartListEntryRecord,
  StartListEntryType,
  StartListSnapshot,
  StartListVersionRecord,
} from '../domain/IStartListRepository';
import { assessStartListRows, assertDistributionCoverage } from '../domain/StartListPolicy';
import type { IParticipantEligibilityReader } from '@/main/shared-infra/operations/ParticipantEligibility';
import { requiredText } from '@/main/domain/guards';
import { compareUtcInstants } from '@/main/domain/compareUtcInstants';
import { normalizeUtcInstant } from '@/main/domain/normalizeUtcInstant';
import { sha256Hex, sha256Json } from '@/main/domain/sha256Json';

import { startListRefusal } from '@/shared/startListLifecycle';

type StartListStatus = StartListVersionDto['status'];

/** The championship data a Start List snapshot is built from. */
export interface StartListSources {
  readonly events: Pick<IChampionshipRecordReader, 'event'>;
  readonly participants: Pick<IParticipantRepository, 'findByEventId'>;
  readonly assignments: Pick<IFiringPointAssignmentRepository, 'findByEventId'>;
}

export class StartListService {
  constructor(
    private readonly repository: IStartListRepository,
    private readonly sources: StartListSources,
    private readonly participantEligibility: IParticipantEligibilityReader,
    private readonly clock: { now(): Date } = { now: () => new Date() },
  ) {}

  list(eventId: string): StartListVersionDto[] {
    return this.projectEvent(this.repository.findByEvent(eventId), eventId);
  }

  createVersion(input: CreateStartListVersionPayload): StartListVersionDto {
    const scheduledStartAt = validIso(input.scheduledStartAt, 'scheduledStartAt');
    const publicationDueAt = validIso(input.publicationDueAt, 'publicationDueAt');
    if (compareUtcInstants(publicationDueAt, scheduledStartAt) > 0) {
      throw new Error('The Start List publication deadline cannot be after the scheduled event start');
    }
    // Check the derived deadline before appending an immutable version.
    substitutionDeadline(scheduledStartAt);
    const snapshot = this.buildSnapshot(input.eventId);
    if (snapshot.rows.length === 0) throw new Error('A Start List cannot be created without participants');
    const sourceSnapshotJson = JSON.stringify(snapshot);
    const createdAt = this.clock.now().toISOString();
    let id = '';
    this.repository.transaction(() => {
      id = crypto.randomUUID();
      this.repository.appendVersion({
        id,
        eventId: input.eventId,
        versionNumber: this.repository.nextVersionNumber(input.eventId, input.listKind),
        listKind: input.listKind,
        disciplineGroup: input.disciplineGroup,
        distributionMode: input.distributionMode,
        scheduledStartAt,
        publicationDueAt,
        sourceSnapshotJson,
        sourceHash: sha256Hex(sourceSnapshotJson),
        snapshot,
        findings: assessStartListRows(snapshot.rows),
        createdBy: requiredText(input.createdBy, 'createdBy'),
        createdAt,
      });
    });
    return this.projectOne(id, input.eventId);
  }

  approveContent(input: StartListApprovalPayload): StartListVersionDto {
    const value = this.requireVersion(input.versionId);
    this.assertDraftUsable(value);
    assertEntryAllowed(value, 'CONTENT_APPROVED');
    if (value.findings.some((finding) => finding.severity === 'BLOCKING')) {
      throw new Error('Resolve all blocking Start List findings and create a new version before approval');
    }
    this.repository.appendEntry(this.newEntry(value.id, 'CONTENT_APPROVED', input));
    return this.projectOne(value.id, value.eventId);
  }

  approvePaperless(input: StartListApprovalPayload): StartListVersionDto {
    const value = this.requireVersion(input.versionId);
    this.assertDraftUsable(value);
    assertEntryAllowed(value, 'PAPERLESS_APPROVED');
    if (input.officialRole !== 'TECHNICAL_DELEGATE') {
      throw new Error('Paperless distribution must be approved by the Technical Delegate');
    }
    this.repository.appendEntry(this.newEntry(value.id, 'PAPERLESS_APPROVED', input));
    return this.projectOne(value.id, value.eventId);
  }

  distribute(input: DistributeStartListPayload): StartListVersionDto {
    const value = this.requireVersion(input.versionId);
    this.assertDraftUsable(value);
    assertEntryAllowed(value, 'DISTRIBUTED');
    if (value.listKind === 'FINAL' && !input.finalReleaseBasis) {
      throw new Error('A Final Start List requires the protest release basis');
    }
    assertDistributionCoverage(value.distributionMode, input.channels);
    this.repository.appendEntry(
      this.newEntry(value.id, 'DISTRIBUTED', input, input.channels, input.finalReleaseBasis ?? null),
    );
    return this.projectOne(value.id, value.eventId);
  }

  voidVersion(input: StartListApprovalPayload): StartListVersionDto {
    const value = this.requireVersion(input.versionId);
    const status = statusOf(value);
    if (status === 'VOID') return this.projectOne(value.id, value.eventId);
    assertEntryAllowed(value, 'VOID');
    this.repository.appendEntry(this.newEntry(value.id, 'VOID', input));
    return this.projectOne(value.id, value.eventId);
  }

  withdrawDistribution(input: StartListApprovalPayload): StartListVersionDto {
    const value = this.requireVersion(input.versionId);
    assertEntryAllowed(value, 'WITHDRAWN');
    this.repository.appendEntry(this.newEntry(value.id, 'WITHDRAWN', input));
    return this.projectOne(value.id, value.eventId);
  }

  private assertDraftUsable(value: StartListVersionRecord): void {
    const status = statusOf(value);
    if (status === 'VOID' || status === 'WITHDRAWN')
      throw new Error(`A ${status.toLowerCase()} Start List cannot be changed`);
    if (!integrityValid(value)) throw new Error('The stored Start List snapshot failed its integrity check');
    if (this.liveSourceHash(value.eventId) !== value.sourceHash) {
      throw new Error('Participants, event data, or firing-point assignments changed; create a new Start List version');
    }
  }

  private newEntry(
    versionId: string,
    type: StartListEntryType,
    input: StartListApprovalPayload,
    channels: readonly StartListDistributionChannelDto[] = [],
    finalReleaseBasis: StartListEntryRecord['finalReleaseBasis'] = null,
  ): StartListEntryRecord {
    return {
      id: crypto.randomUUID(),
      versionId,
      type,
      officialName: requiredText(input.officialName, 'officialName'),
      officialRole: input.officialRole,
      statement: requiredText(input.statement, 'statement'),
      channels: [...channels],
      finalReleaseBasis,
      recordedAt: this.clock.now().toISOString(),
    };
  }

  private requireVersion(id: string): StartListVersionRecord {
    const value = this.repository.findById(id);
    if (!value) throw new Error(`Start List version not found: ${id}`);
    return value;
  }

  private projectOne(id: string, eventId: string): StartListVersionDto {
    const value = this.projectEvent(this.repository.findByEvent(eventId), eventId).find(
      (candidate) => candidate.id === id,
    );
    if (!value) throw new Error(`Start List version not found after persistence: ${id}`);
    return value;
  }

  private projectEvent(records: readonly StartListVersionRecord[], eventId: string): StartListVersionDto[] {
    let liveHash: string | null = null;
    try {
      liveHash = this.liveSourceHash(eventId);
    } catch {
      liveHash = null;
    }
    const currentByKind = new Map<string, number>();
    for (const value of records) {
      if (statusOf(value) !== 'DISTRIBUTED') continue;
      currentByKind.set(value.listKind, Math.max(currentByKind.get(value.listKind) ?? 0, value.versionNumber));
    }
    return records.map((value) =>
      this.toDto(value, liveHash, currentByKind.get(value.listKind) === value.versionNumber),
    );
  }

  private toDto(value: StartListVersionRecord, liveHash: string | null, isCurrent: boolean): StartListVersionDto {
    const contentApproval = findEntry(value, 'CONTENT_APPROVED');
    const paperlessApproval = findEntry(value, 'PAPERLESS_APPROVED');
    const distributions = value.entries.filter((entry) => entry.type === 'DISTRIBUTED');
    const voidEntry = findEntry(value, 'VOID');
    const withdrawalEntry = findEntry(value, 'WITHDRAWN');
    const firstDistribution = distributions[0] ?? null;
    return {
      id: value.id,
      eventId: value.eventId,
      versionNumber: value.versionNumber,
      listKind: value.listKind,
      disciplineGroup: value.disciplineGroup,
      distributionMode: value.distributionMode,
      eventNameSnapshot: value.snapshot.eventName,
      competitionTypeIdSnapshot: value.snapshot.competitionTypeId,
      scheduledStartAt: value.scheduledStartAt,
      publicationDueAt: value.publicationDueAt,
      substitutionDeadlineAt: substitutionDeadline(value.scheduledStartAt),
      sourceHash: value.sourceHash,
      rows: value.snapshot.rows,
      findings: value.findings,
      createdBy: value.createdBy,
      createdAt: value.createdAt,
      status: statusOf(value),
      contentApproval: toEntryDto(contentApproval),
      paperlessApproval: toEntryDto(paperlessApproval),
      distributions: distributions.map(toEntryDtoRequired),
      voidEntry: toEntryDto(voidEntry),
      withdrawalEntry: toEntryDto(withdrawalEntry),
      distributedChannels: [...new Set(distributions.flatMap((entry) => entry.channels))],
      deadlineStatus: firstDistribution
        ? compareUtcInstants(firstDistribution.recordedAt, value.publicationDueAt) <= 0
          ? 'ON_TIME'
          : 'LATE'
        : 'PENDING',
      stale: liveHash !== value.sourceHash,
      integrityValid: integrityValid(value),
      isCurrent,
    };
  }

  private liveSourceHash(eventId: string): string {
    return sha256Json(this.buildSnapshot(eventId));
  }

  private buildSnapshot(eventId: string): StartListSnapshot {
    const event = this.sources.events.event(eventId);
    if (!event) throw new Error(`Event not found: ${eventId}`);
    const assignmentsByParticipant = new Map(
      this.sources.assignments.findByEventId(eventId).map((assignment) => [assignment.participantId.value, assignment]),
    );
    const participants = this.sources.participants.findByEventId(eventId);
    const blocked = this.participantEligibility.blockedForEvent(
      eventId,
      participants.map((participant) => participant.id.value),
    );
    const rows = participants
      .map((participant) => {
        const assignment = assignmentsByParticipant.get(participant.id.value);
        const sanction = blocked.get(participant.id.value);
        const projectedEntryStatus = sanction
          ? projectIneligibleEntryStatus(sanction.blockingCode)
          : participant.officialEntry.entryStatus;
        return {
          participantId: participant.id.value,
          startNumber: participant.officialEntry.startNumber,
          issfId: participant.officialEntry.issfId,
          athleteName: participant.playerName,
          familyName: participant.familyName,
          affiliation: participant.affiliation,
          nationCode: participant.officialEntry.nationCode,
          gender: participant.officialEntry.gender,
          entryStatus: projectedEntryStatus,
          teamId: participant.officialEntry.teamId,
          teamName: participant.officialEntry.teamName,
          relayNumber: assignment?.relayNumber ?? null,
          firingPointNumber: assignment?.firingPointNumber ?? null,
        };
      })
      .sort(compareRows);
    return { eventName: event.name, competitionTypeId: event.eventType, rows };
  }
}

function projectIneligibleEntryStatus(code: string | null): StartListRowDto['entryStatus'] {
  if (code === 'DSQ' || code === 'DQB' || code === 'AD_DSQ') return code;
  return 'DQB';
}

function assertEntryAllowed(value: StartListVersionRecord, action: StartListEntryType) {
  const refusal = startListRefusal(
    {
      status: statusOf(value),
      distributionMode: value.distributionMode,
      contentApproval: findEntry(value, 'CONTENT_APPROVED'),
      paperlessApproval: findEntry(value, 'PAPERLESS_APPROVED'),
    },
    action,
  );
  if (refusal) throw new Error(refusal);
}

function statusOf(value: StartListVersionRecord): StartListStatus {
  if (findEntry(value, 'VOID')) return 'VOID';
  if (findEntry(value, 'WITHDRAWN')) return 'WITHDRAWN';
  if (findEntry(value, 'DISTRIBUTED')) return 'DISTRIBUTED';
  if (findEntry(value, 'CONTENT_APPROVED')) return 'APPROVED';
  return 'DRAFT';
}

function findEntry(value: StartListVersionRecord, type: StartListEntryType): StartListEntryRecord | null {
  return value.entries.find((entry) => entry.type === type) ?? null;
}

function integrityValid(value: StartListVersionRecord): boolean {
  return (
    sha256Hex(value.sourceSnapshotJson) === value.sourceHash &&
    JSON.stringify(value.snapshot) === value.sourceSnapshotJson
  );
}

function toEntryDto(value: StartListEntryRecord | null): StartListEntryDto | null {
  return value ? toEntryDtoRequired(value) : null;
}

function toEntryDtoRequired(value: StartListEntryRecord): StartListEntryDto {
  return { ...value, channels: [...value.channels] };
}

function compareRows(left: StartListSnapshot['rows'][number], right: StartListSnapshot['rows'][number]): number {
  return (
    (left.relayNumber ?? Number.MAX_SAFE_INTEGER) - (right.relayNumber ?? Number.MAX_SAFE_INTEGER) ||
    (left.firingPointNumber ?? Number.MAX_SAFE_INTEGER) - (right.firingPointNumber ?? Number.MAX_SAFE_INTEGER) ||
    left.participantId.localeCompare(right.participantId)
  );
}

function validIso(value: string, name: string): string {
  const normalized = normalizeUtcInstant(value);
  if (!normalized) throw new Error(`${name} must be a valid UTC date-time`);
  return normalized;
}

function substitutionDeadline(start: string): string {
  const deadline = normalizeUtcInstant(start, -60 * 60_000);
  if (!deadline) throw new Error('The Start List substitution deadline must fall within a four-digit UTC year');
  return deadline;
}
