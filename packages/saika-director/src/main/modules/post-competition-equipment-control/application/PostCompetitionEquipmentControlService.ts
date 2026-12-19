import { isConfirmedFailure, equipmentControlRefusals } from '@/shared/equipmentControlStatus';
import type {
  ConfirmEquipmentControlFailurePayload,
  IssueEquipmentControlNoticePayload,
  PostCompetitionEquipmentCheckDto,
  RecordEquipmentControlTestPayload,
  SelectEquipmentControlAthletesPayload,
  VoidEquipmentControlCheckPayload,
} from '@/shared/ipc/contracts';

import type { IPostCompetitionEquipmentCheckRepository } from '../domain/IPostCompetitionEquipmentCheckRepository';
import {
  equipmentControlAuthorityReference,
  createEquipmentControlEntry,
  equipmentControlCheckStatus,
  PostCompetitionEquipmentCheck,
  type EquipmentControlEntry,
} from '../domain/PostCompetitionEquipmentCheck';
import type { IEquipmentControlSubjectSource } from './EquipmentControlSubjectSource';

export class PostCompetitionEquipmentControlService {
  constructor(
    private readonly repository: IPostCompetitionEquipmentCheckRepository,
    private readonly subjects: IEquipmentControlSubjectSource,
    private readonly now: () => Date = () => new Date(),
  ) {}

  list(championshipId: string): PostCompetitionEquipmentCheckDto[] {
    const checks = this.repository.findByChampionship(championshipId);
    const histories = this.repository.findEntries(checks.map((check) => check.id));
    return checks.map((check) => this.project(check, histories.get(check.id) ?? []));
  }

  select(input: SelectEquipmentControlAthletesPayload): PostCompetitionEquipmentCheckDto[] {
    const participantIds = [...new Set(input.participantIds)];
    const existing = this.repository.findByChampionship(input.championshipId);
    const histories = this.repository.findEntries(existing.map((check) => check.id));
    const existingActive = existing.filter(
      (check) => equipmentControlCheckStatus(histories.get(check.id) ?? []) !== 'VOIDED',
    );
    const checks = participantIds.map((participantId) => {
      const subject = this.subjects.find(input.eventId, participantId);
      if (!subject || subject.championshipId !== input.championshipId) {
        throw new Error(`Participant ${participantId} does not belong to the selected event and Championship`);
      }
      if (
        existingActive.some(
          (check) =>
            check.eventId === input.eventId &&
            check.participantId === participantId &&
            check.selectionBasis === input.selectionBasis,
        )
      ) {
        throw new Error(`An active ${input.selectionBasis} check already exists for ${subject.athleteName}`);
      }
      return PostCompetitionEquipmentCheck.create({
        ...subject,
        selectionBasis: input.selectionBasis,
        selectionStatement: input.selectionStatement,
        selectedBy: input.selectedBy,
        selectedAt: new Date(input.selectedAt),
        recordedAt: this.now(),
      });
    });
    this.repository.appendChecks(checks);
    return checks.map((check) => this.project(check, []));
  }

  issueNotice(input: IssueEquipmentControlNoticePayload): PostCompetitionEquipmentCheckDto {
    const { check } = this.requireAction(input.checkId, 'notice');
    this.repository.appendEntry(
      createEquipmentControlEntry({
        type: 'NOTICE_ISSUED',
        checkId: check.id,
        deliveryMethod: input.deliveryMethod,
        noticeReference: input.noticeReference,
        officialName: input.officialName,
        statement: input.statement,
        occurredAt: new Date(input.issuedAt),
        recordedAt: this.now(),
      }),
    );
    return this.project(check, this.entriesFor(check.id));
  }

  recordTest(input: RecordEquipmentControlTestPayload): PostCompetitionEquipmentCheckDto {
    const { check } = this.requireAction(input.checkId, input.outcome === 'DID_NOT_REPORT' ? 'nonReport' : 'test');
    this.repository.appendEntry(
      createEquipmentControlEntry({
        type: 'TEST_RECORDED',
        checkId: check.id,
        outcome: input.outcome,
        testedItems: input.testedItems,
        clothingOrTapingCheck: input.clothingOrTapingCheck,
        sameGenderJudgeAvailable: input.sameGenderJudgeAvailable,
        attempts: input.attempts,
        performedBy: input.performedBy,
        equipmentControlJurySupervisor: input.equipmentControlJurySupervisor,
        statement: input.statement,
        occurredAt: new Date(input.testedAt),
        recordedAt: this.now(),
      }),
    );
    return this.project(check, this.entriesFor(check.id));
  }

  confirmFailure(input: ConfirmEquipmentControlFailurePayload): PostCompetitionEquipmentCheckDto {
    const { check, entries } = this.requireAction(input.checkId, 'confirm');
    const result = entries.find((entry) => entry.type === 'TEST_RECORDED')!;
    this.repository.appendEntry(
      createEquipmentControlEntry({
        type: 'FAILURE_CONFIRMED',
        checkId: check.id,
        confirmsEntryId: result.id,
        calibrationReference: input.calibrationReference,
        confirmedBy: input.confirmedBy,
        confirmerRole: input.confirmerRole,
        testPerformedCorrectly: true,
        statement: input.statement,
        occurredAt: new Date(input.confirmedAt),
        recordedAt: this.now(),
      }),
    );
    return this.project(check, this.entriesFor(check.id));
  }

  voidCheck(input: VoidEquipmentControlCheckPayload): PostCompetitionEquipmentCheckDto {
    const { check } = this.requireAction(input.checkId, 'voidCheck');
    this.repository.appendEntry(
      createEquipmentControlEntry({
        type: 'CHECK_VOIDED',
        checkId: check.id,
        officialName: input.officialName,
        statement: input.reason,
        occurredAt: new Date(input.voidedAt),
        recordedAt: this.now(),
      }),
    );
    return this.project(check, this.entriesFor(check.id));
  }

  private requireAction(
    checkId: string,
    action: keyof ReturnType<typeof equipmentControlRefusals>,
  ): {
    check: PostCompetitionEquipmentCheck;
    entries: EquipmentControlEntry[];
  } {
    const check = this.repository.findById(checkId);
    if (!check) throw new Error(`Post-competition equipment check ${checkId} not found`);
    const entries = this.entriesFor(check.id);
    const refusal = equipmentControlRefusals(equipmentControlCheckStatus(entries), entries)[action];
    if (refusal) throw new Error(refusal);
    return { check, entries };
  }

  private entriesFor(checkId: string): EquipmentControlEntry[] {
    return this.repository.findEntries([checkId]).get(checkId) ?? [];
  }
  private project(
    check: PostCompetitionEquipmentCheck,
    entries: readonly EquipmentControlEntry[],
  ): PostCompetitionEquipmentCheckDto {
    const status = equipmentControlCheckStatus(entries);
    return {
      id: check.id,
      championshipId: check.championshipId,
      eventId: check.eventId,
      eventName: check.eventName,
      eventType: check.eventType,
      round: check.round,
      participantId: check.participantId,
      athleteName: check.athleteName,
      startNumber: check.startNumber,
      gender: check.gender,
      selectionBasis: check.selectionBasis,
      selectionStatement: check.selectionStatement,
      selectedBy: check.selectedBy,
      selectedAt: check.selectedAt.toISOString(),
      recordedAt: check.recordedAt.toISOString(),
      ruleReferences: [...check.ruleReferences],
      status,
      separateDisqualificationActionRequired: isConfirmedFailure(status),
      sanctionAuthorityReference: equipmentControlAuthorityReference(check.id),
      entries: entries.map(toEntryDto),
    };
  }
}

function toEntryDto(entry: EquipmentControlEntry): PostCompetitionEquipmentCheckDto['entries'][number] {
  const base = {
    id: entry.id,
    checkId: entry.checkId,
    statement: entry.statement,
    occurredAt: entry.occurredAt.toISOString(),
    recordedAt: entry.recordedAt.toISOString(),
  };
  switch (entry.type) {
    case 'NOTICE_ISSUED':
      return { ...base, ...entry, occurredAt: base.occurredAt, recordedAt: base.recordedAt };
    case 'TEST_RECORDED':
      return {
        ...base,
        ...entry,
        testedItems: [...entry.testedItems],
        occurredAt: base.occurredAt,
        recordedAt: base.recordedAt,
      };
    case 'FAILURE_CONFIRMED':
      return { ...base, ...entry, occurredAt: base.occurredAt, recordedAt: base.recordedAt };
    case 'CHECK_VOIDED':
      return { ...base, ...entry, occurredAt: base.occurredAt, recordedAt: base.recordedAt };
  }
}
