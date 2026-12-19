import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, optionalText, validDate } from '@/main/domain/guards';
import {
  TARGET_EXAMINATION_ENTRY_TYPES,
  type TARGET_EXAMINATION_STATUSES,
} from '@/shared/ipc/contracts/targetExaminations.contract';

export type TargetExaminationEntryType = (typeof TARGET_EXAMINATION_ENTRY_TYPES)[number];
export type TargetExaminationStatus = (typeof TARGET_EXAMINATION_STATUSES)[number];

interface CreateTargetExaminationEntryProps {
  caseId: string;
  type: TargetExaminationEntryType;
  statement: string;
  ruleReference?: string;
  officialName: string;
  recordedAt?: Date;
}

interface TargetExaminationEntryFields {
  id: string;
  caseId: string;
  type: TargetExaminationEntryType;
  statement: string;
  ruleReference: string | null;
  officialName: string;
  recordedAt: Date;
}

/** Immutable audit entry appended to a target-examination case. */
export class TargetExaminationEntry extends frozenRecord<TargetExaminationEntryFields>() {
  private constructor(fields: TargetExaminationEntryFields) {
    super(fields);
  }

  static create(props: CreateTargetExaminationEntryProps): TargetExaminationEntry {
    if (!TARGET_EXAMINATION_ENTRY_TYPES.includes(props.type)) throw new Error('entry type is invalid');
    const ruleReference = optionalText(props.ruleReference);
    if (props.type === 'DECISION' && ruleReference === null) {
      throw new Error('ruleReference is required for a decision');
    }
    const recordedAt = validDate(props.recordedAt ?? new Date(), 'recordedAt');
    return new TargetExaminationEntry({
      id: crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      type: props.type,
      statement: requiredText(props.statement, 'statement'),
      ruleReference,
      officialName: requiredText(props.officialName, 'officialName'),
      recordedAt,
    });
  }

  static reconstruct(props: TargetExaminationEntryFields): TargetExaminationEntry {
    return new TargetExaminationEntry({
      id: props.id,
      caseId: props.caseId,
      type: props.type,
      statement: props.statement,
      ruleReference: props.ruleReference,
      officialName: props.officialName,
      recordedAt: new Date(props.recordedAt.getTime()),
    });
  }
}

export interface TargetExaminationState {
  status: TargetExaminationStatus;
  evidenceHoldActive: boolean;
}

/** Derives mutable workflow state exclusively from append order. */
export function getTargetExaminationState(entries: readonly TargetExaminationEntry[]): TargetExaminationState {
  let status: TargetExaminationStatus = 'OPEN';
  let evidenceHoldActive = true;

  for (const entry of entries) {
    switch (entry.type) {
      case 'HOLD_RELEASED':
        evidenceHoldActive = false;
        break;
      case 'HOLD_REINSTATED':
        evidenceHoldActive = true;
        break;
      case 'CLOSED':
        status = 'CLOSED';
        break;
      case 'REOPENED':
        status = 'OPEN';
        evidenceHoldActive = true;
        break;
      case 'VOID':
        status = 'VOID';
        evidenceHoldActive = false;
        break;
      case 'NOTE':
      case 'DECISION':
        break;
    }
  }

  return { status, evidenceHoldActive };
}
