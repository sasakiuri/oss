import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, validDate, optionalText } from '@/main/domain/guards';
import {
  RANGE_INTERRUPTION_ENTRY_TYPES,
  type RANGE_INTERRUPTION_STATUSES,
} from '@/shared/ipc/contracts/rangeInterruptions.contract';

export type RangeInterruptionEntryType = (typeof RANGE_INTERRUPTION_ENTRY_TYPES)[number];
export type RangeInterruptionStatus = (typeof RANGE_INTERRUPTION_STATUSES)[number];

export interface CreateRangeInterruptionEntryProps {
  caseId: string;
  type: RangeInterruptionEntryType;
  occurredAt: Date;
  statement: string;
  officialName: string;
  ruleReference?: string;
  lostTimeSeconds?: number;
  extensionSeconds?: number;
  authorizedRemainingSeconds?: number;
  unlimitedSightingShots?: boolean;
  incidentReportReference?: string;
  commandId?: string;
  recordedAt?: Date;
}

/** The recorded fields of a range interruption entry. */
export interface RangeInterruptionEntryFields {
  readonly id: string;
  readonly caseId: string;
  readonly type: RangeInterruptionEntryType;
  readonly occurredAt: Date;
  readonly statement: string;
  readonly officialName: string;
  readonly ruleReference: string | null;
  readonly lostTimeSeconds: number | null;
  readonly extensionSeconds: number | null;
  readonly authorizedRemainingSeconds: number | null;
  readonly unlimitedSightingShots: boolean | null;
  readonly incidentReportReference: string | null;
  readonly commandId: string | null;
  readonly recordedAt: Date;
}

/** Structured, immutable audit entry for an interruption workflow. */
export class RangeInterruptionEntry extends frozenRecord<RangeInterruptionEntryFields>() {
  private constructor(fields: RangeInterruptionEntryFields) {
    super(fields);
  }

  static create(props: CreateRangeInterruptionEntryProps): RangeInterruptionEntry {
    if (!RANGE_INTERRUPTION_ENTRY_TYPES.includes(props.type)) throw new Error('entry type is invalid');
    validateStructuredFields(props);
    return new RangeInterruptionEntry({
      id: crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      type: props.type,
      occurredAt: validDate(props.occurredAt, 'occurredAt'),
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      ruleReference: optionalText(props.ruleReference),
      lostTimeSeconds: props.lostTimeSeconds ?? null,
      extensionSeconds: props.extensionSeconds ?? null,
      authorizedRemainingSeconds: props.authorizedRemainingSeconds ?? null,
      unlimitedSightingShots: props.unlimitedSightingShots ?? null,
      incidentReportReference: optionalText(props.incidentReportReference),
      commandId: optionalText(props.commandId),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
    });
  }

  static reconstruct(fields: RangeInterruptionEntryFields): RangeInterruptionEntry {
    return new RangeInterruptionEntry({
      ...fields,
      occurredAt: validDate(fields.occurredAt, 'occurredAt'),
      recordedAt: validDate(fields.recordedAt, 'recordedAt'),
    });
  }
}

export interface RangeInterruptionState {
  status: RangeInterruptionStatus;
  dataHoldActive: boolean;
  endedEntry: RangeInterruptionEntry | null;
  grantEntry: RangeInterruptionEntry | null;
}

/** Derives workflow state exclusively from the append-only entry stream. */
export function getRangeInterruptionState(entries: readonly RangeInterruptionEntry[]): RangeInterruptionState {
  let operationalStatus: Exclude<RangeInterruptionStatus, 'CLOSED' | 'VOID'> = 'OPEN';
  let status: RangeInterruptionStatus = 'OPEN';
  let endedEntry: RangeInterruptionEntry | null = null;
  let grantEntry: RangeInterruptionEntry | null = null;

  for (const entry of entries) {
    switch (entry.type) {
      case 'ENDED':
        operationalStatus = 'ENDED';
        status = 'ENDED';
        endedEntry = entry;
        break;
      case 'TIME_GRANTED':
        operationalStatus = 'GRANTED';
        status = 'GRANTED';
        grantEntry = entry;
        break;
      case 'RESUME_APPLIED':
        operationalStatus = 'RESUMED';
        status = 'RESUMED';
        break;
      case 'CLOSED':
        status = 'CLOSED';
        break;
      case 'REOPENED':
        status = operationalStatus;
        break;
      case 'VOID':
        status = 'VOID';
        break;
      case 'PAUSE_APPLIED':
      case 'MATCH_RESUMED':
      case 'NOTE':
        break;
    }
  }

  return { status, dataHoldActive: status !== 'CLOSED' && status !== 'VOID', endedEntry, grantEntry };
}

function validateStructuredFields(props: CreateRangeInterruptionEntryProps): void {
  for (const [name, value] of [
    ['lostTimeSeconds', props.lostTimeSeconds],
    ['extensionSeconds', props.extensionSeconds],
    ['authorizedRemainingSeconds', props.authorizedRemainingSeconds],
  ] as const) {
    if (value !== undefined && (!Number.isInteger(value) || value < 0)) throw new Error(`${name} must be non-negative`);
  }

  if (props.type === 'ENDED' && props.lostTimeSeconds === undefined) {
    throw new Error('lostTimeSeconds is required when ending an interruption');
  }
  if (props.type === 'TIME_GRANTED') {
    if (props.extensionSeconds === undefined || props.authorizedRemainingSeconds === undefined) {
      throw new Error('A time grant requires extensionSeconds and authorizedRemainingSeconds');
    }
    if (props.unlimitedSightingShots === undefined) {
      throw new Error('A time grant must state whether unlimited sighting shots are authorized');
    }
    if (!optionalText(props.incidentReportReference)) {
      throw new Error('A Range Incident Report reference is required for a time grant');
    }
    if (!optionalText(props.ruleReference)) throw new Error('A time grant requires a rule reference');
  }
  if (
    (props.type === 'PAUSE_APPLIED' || props.type === 'RESUME_APPLIED' || props.type === 'MATCH_RESUMED') &&
    !optionalText(props.commandId)
  ) {
    throw new Error('commandId is required when recording an applied Lane command');
  }
}
