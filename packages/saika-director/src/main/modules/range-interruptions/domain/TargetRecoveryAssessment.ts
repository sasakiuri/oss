import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, validDate } from '@/main/domain/guards';

export interface CreateTargetRecoveryAssessmentProps {
  id?: string;
  caseId: string;
  repairCompletedAt?: Date;
  movedToReserveFiringPoint: boolean;
  reserveFiringPointNumber?: number;
  statement: string;
  officialName: string;
  assessedAt?: Date;
}

interface TargetRecoveryAssessmentFields {
  readonly id: string;
  readonly caseId: string;
  readonly repairCompletedAt: Date | null;
  readonly movedToReserveFiringPoint: boolean;
  readonly reserveFiringPointNumber: number | null;
  readonly statement: string;
  readonly officialName: string;
  readonly assessedAt: Date;
}

/**
 * Append-only facts used to decide whether ISSF 6.10.9.2 applies.
 *
 * This is separate from the interruption entry stream: recording
 * equipment recovery never grants time and can be replaced by a later
 * assessment without rewriting earlier evidence.
 */
export class TargetRecoveryAssessment extends frozenRecord<TargetRecoveryAssessmentFields>() {
  private constructor(fields: TargetRecoveryAssessmentFields) {
    super(fields);
  }

  static create(props: CreateTargetRecoveryAssessmentProps): TargetRecoveryAssessment {
    return new TargetRecoveryAssessment({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      repairCompletedAt: props.repairCompletedAt ? validDate(props.repairCompletedAt, 'repairCompletedAt') : null,
      movedToReserveFiringPoint: props.movedToReserveFiringPoint,
      reserveFiringPointNumber: validPositiveInteger(props.reserveFiringPointNumber, 'reserveFiringPointNumber'),
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      assessedAt: validDate(props.assessedAt ?? new Date(), 'assessedAt'),
    });
  }

  static reconstruct(props: TargetRecoveryAssessmentFields): TargetRecoveryAssessment {
    return new TargetRecoveryAssessment({
      id: requiredText(props.id, 'id'),
      caseId: requiredText(props.caseId, 'caseId'),
      repairCompletedAt: props.repairCompletedAt ? validDate(props.repairCompletedAt, 'repairCompletedAt') : null,
      movedToReserveFiringPoint: props.movedToReserveFiringPoint,
      reserveFiringPointNumber: validPositiveInteger(
        props.reserveFiringPointNumber ?? undefined,
        'reserveFiringPointNumber',
      ),
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      assessedAt: validDate(props.assessedAt, 'assessedAt'),
    });
  }
}

function validPositiveInteger(value: number | undefined, name: string): number | null {
  if (value === undefined) return null;
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be positive`);
  return value;
}
