import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, validDate, optionalText } from '@/main/domain/guards';
import { TARGET_EXAMINATION_ISSUE_KINDS } from '@/shared/ipc/contracts/targetExaminations.contract';

export type TargetExaminationIssueKind = (typeof TARGET_EXAMINATION_ISSUE_KINDS)[number];

export interface CreateTargetExaminationCaseProps {
  issueKind: TargetExaminationIssueKind;
  occurredAt: Date;
  laneId?: string;
  firingPointNumber?: number;
  relayNumber?: number;
  athleteName?: string;
  shotId?: string;
  summary: string;
  details: string;
  ruleReferences: string;
  openedBy: string;
  createdAt?: Date;
}

interface TargetExaminationCaseFields {
  readonly id: string;
  readonly issueKind: TargetExaminationIssueKind;
  readonly occurredAt: Date;
  readonly laneId: string | null;
  readonly firingPointNumber: number | null;
  readonly relayNumber: number | null;
  readonly athleteName: string | null;
  readonly shotId: string | null;
  readonly summary: string;
  readonly details: string;
  readonly ruleReferences: string;
  readonly openedBy: string;
  readonly createdAt: Date;
}

/** Immutable facts captured when an EST target examination starts. */
export class TargetExaminationCase extends frozenRecord<TargetExaminationCaseFields>() {
  private constructor(fields: TargetExaminationCaseFields) {
    super(fields);
  }

  static create(props: CreateTargetExaminationCaseProps): TargetExaminationCase {
    validateIssueKind(props.issueKind);
    const occurredAt = validDate(props.occurredAt, 'occurredAt');
    const createdAt = validDate(props.createdAt ?? new Date(), 'createdAt');
    validPositiveInteger(props.firingPointNumber, 'firingPointNumber');
    validPositiveInteger(props.relayNumber, 'relayNumber');

    return new TargetExaminationCase({
      id: crypto.randomUUID(),
      issueKind: props.issueKind,
      occurredAt,
      laneId: optionalText(props.laneId),
      firingPointNumber: props.firingPointNumber ?? null,
      relayNumber: props.relayNumber ?? null,
      athleteName: optionalText(props.athleteName),
      shotId: optionalText(props.shotId),
      summary: requiredText(props.summary, 'summary'),
      details: requiredText(props.details, 'details'),
      ruleReferences: requiredText(props.ruleReferences, 'ruleReferences'),
      openedBy: requiredText(props.openedBy, 'openedBy'),
      createdAt,
    });
  }

  static reconstruct(props: TargetExaminationCaseFields): TargetExaminationCase {
    validateIssueKind(props.issueKind);
    return new TargetExaminationCase({
      id: requiredText(props.id, 'id'),
      issueKind: props.issueKind,
      occurredAt: validDate(props.occurredAt, 'occurredAt'),
      laneId: props.laneId,
      firingPointNumber: props.firingPointNumber,
      relayNumber: props.relayNumber,
      athleteName: props.athleteName,
      shotId: props.shotId,
      summary: props.summary,
      details: props.details,
      ruleReferences: props.ruleReferences,
      openedBy: props.openedBy,
      createdAt: validDate(props.createdAt, 'createdAt'),
    });
  }
}

function validateIssueKind(value: TargetExaminationIssueKind): void {
  if (!TARGET_EXAMINATION_ISSUE_KINDS.includes(value)) throw new Error('issueKind is invalid');
}

function validPositiveInteger(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
    throw new Error(`${name} must be positive`);
  }
}
