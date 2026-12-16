import {
  createQualificationTimedTargetInterruptionContext,
  type QualificationTimedTargetInterruptionContext,
} from './QualificationTimedTargetInterruptionContext';
import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, validDate, optionalText } from '@/main/domain/guards';
import {
  RANGE_INTERRUPTION_CAUSES,
  RANGE_INTERRUPTION_PHASES,
} from '@/shared/ipc/contracts/rangeInterruptions.contract';

export type RangeInterruptionCause = (typeof RANGE_INTERRUPTION_CAUSES)[number];
export type RangeInterruptionPhase = (typeof RANGE_INTERRUPTION_PHASES)[number];

export interface CreateRangeInterruptionCaseProps {
  id?: string;
  cause: RangeInterruptionCause;
  phase: RangeInterruptionPhase;
  startedAt: Date;
  remainingSecondsAtStart: number;
  laneId?: string;
  firingPointNumber?: number;
  athleteName?: string;
  summary: string;
  details: string;
  openedBy: string;
  qualificationTimedTargetContext?: QualificationTimedTargetInterruptionContext;
  createdAt?: Date;
}

/** The recorded facts of a range interruption. */
export interface RangeInterruptionCaseFields {
  readonly id: string;
  readonly cause: RangeInterruptionCause;
  readonly phase: RangeInterruptionPhase;
  readonly startedAt: Date;
  readonly remainingSecondsAtStart: number;
  readonly laneId: string | null;
  readonly firingPointNumber: number | null;
  readonly athleteName: string | null;
  readonly summary: string;
  readonly details: string;
  readonly openedBy: string;
  readonly qualificationTimedTargetContext: QualificationTimedTargetInterruptionContext | null;
  readonly createdAt: Date;
}

/** Immutable facts captured at the start of an ISSF range interruption. */
export class RangeInterruptionCase extends frozenRecord<RangeInterruptionCaseFields>() {
  private constructor(fields: RangeInterruptionCaseFields) {
    super(fields);
  }

  static create(props: CreateRangeInterruptionCaseProps): RangeInterruptionCase {
    validateCause(props.cause);
    validatePhase(props.phase);
    validNonNegativeInteger(props.remainingSecondsAtStart, 'remainingSecondsAtStart');
    validPositiveInteger(props.firingPointNumber, 'firingPointNumber');

    return new RangeInterruptionCase({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      cause: props.cause,
      phase: props.phase,
      startedAt: validDate(props.startedAt, 'startedAt'),
      remainingSecondsAtStart: props.remainingSecondsAtStart,
      laneId: optionalText(props.laneId),
      firingPointNumber: props.firingPointNumber ?? null,
      athleteName: optionalText(props.athleteName),
      summary: requiredText(props.summary, 'summary'),
      details: requiredText(props.details, 'details'),
      openedBy: requiredText(props.openedBy, 'openedBy'),
      qualificationTimedTargetContext: props.qualificationTimedTargetContext
        ? createQualificationTimedTargetInterruptionContext(props.qualificationTimedTargetContext)
        : null,
      createdAt: validDate(props.createdAt ?? new Date(), 'createdAt'),
    });
  }

  static reconstruct(fields: RangeInterruptionCaseFields): RangeInterruptionCase {
    validateCause(fields.cause);
    validatePhase(fields.phase);
    validNonNegativeInteger(fields.remainingSecondsAtStart, 'remainingSecondsAtStart');
    return new RangeInterruptionCase({
      ...fields,
      id: requiredText(fields.id, 'id'),
      startedAt: validDate(fields.startedAt, 'startedAt'),
      qualificationTimedTargetContext: fields.qualificationTimedTargetContext
        ? createQualificationTimedTargetInterruptionContext(fields.qualificationTimedTargetContext)
        : null,
      createdAt: validDate(fields.createdAt, 'createdAt'),
    });
  }
}

function validateCause(value: RangeInterruptionCause): void {
  if (!RANGE_INTERRUPTION_CAUSES.includes(value)) throw new Error('cause is invalid');
}

function validatePhase(value: RangeInterruptionPhase): void {
  if (!RANGE_INTERRUPTION_PHASES.includes(value)) throw new Error('phase is invalid');
}

function validPositiveInteger(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 1)) throw new Error(`${name} must be positive`);
}

function validNonNegativeInteger(value: number, name: string): void {
  if (!Number.isInteger(value) || value < 0) throw new Error(`${name} must be non-negative`);
}
