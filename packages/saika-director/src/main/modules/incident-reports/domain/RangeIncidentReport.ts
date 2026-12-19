import { frozenRecord } from '@/main/domain/frozenRecord';
import { optionalText, requiredText } from '@/main/domain/guards';
import type { IncidentReportOfficialRole } from './RangeIncidentReportEntry';
import { INCIDENT_REPORT_OFFICIAL_ROLES } from '@/shared/ipc/contracts/incidentReports.contract';

export interface CreateRangeIncidentReportProps {
  eventId: string;
  serialNumber: string;
  eventName: string;
  occurredAt: Date;
  relayNumber?: number;
  firingPointNumber?: number;
  athleteName?: string;
  bibNumber?: string;
  nationality?: string;
  stage?: string;
  series?: string;
  details: string;
  ruleReferences: string;
  penalty?: string;
  scoreAmendmentReference?: string;
  initiatorRole: IncidentReportOfficialRole;
  initiatorName: string;
  createdAt?: Date;
}

interface RangeIncidentReportFields {
  readonly id: string;
  readonly eventId: string;
  readonly serialNumber: string;
  readonly eventName: string;
  readonly occurredAt: Date;
  readonly relayNumber: number | null;
  readonly firingPointNumber: number | null;
  readonly athleteName: string | null;
  readonly bibNumber: string | null;
  readonly nationality: string | null;
  readonly stage: string | null;
  readonly series: string | null;
  readonly details: string;
  readonly ruleReferences: string;
  readonly penalty: string | null;
  readonly scoreAmendmentReference: string | null;
  readonly initiatorRole: IncidentReportOfficialRole;
  readonly initiatorName: string;
  readonly createdAt: Date;
}

/** Immutable facts captured when an ISSF Range Incident Report is initiated. */
export class RangeIncidentReport extends frozenRecord<RangeIncidentReportFields>() {
  private constructor(fields: RangeIncidentReportFields) {
    super(fields);
  }

  static create(props: CreateRangeIncidentReportProps): RangeIncidentReport {
    validate(props);
    return new RangeIncidentReport({
      id: crypto.randomUUID(),
      eventId: props.eventId,
      serialNumber: props.serialNumber.trim(),
      eventName: props.eventName.trim(),
      occurredAt: new Date(props.occurredAt.getTime()),
      relayNumber: props.relayNumber ?? null,
      firingPointNumber: props.firingPointNumber ?? null,
      athleteName: optionalText(props.athleteName),
      bibNumber: optionalText(props.bibNumber),
      nationality: optionalText(props.nationality),
      stage: optionalText(props.stage),
      series: optionalText(props.series),
      details: props.details.trim(),
      ruleReferences: props.ruleReferences.trim(),
      penalty: optionalText(props.penalty),
      scoreAmendmentReference: optionalText(props.scoreAmendmentReference),
      initiatorRole: props.initiatorRole,
      initiatorName: props.initiatorName.trim(),
      createdAt: validDate(props.createdAt, 'createdAt'),
    });
  }

  static reconstruct(props: RangeIncidentReportFields): RangeIncidentReport {
    return new RangeIncidentReport({
      id: props.id,
      eventId: props.eventId,
      serialNumber: props.serialNumber,
      eventName: props.eventName,
      occurredAt: new Date(props.occurredAt.getTime()),
      relayNumber: props.relayNumber,
      firingPointNumber: props.firingPointNumber,
      athleteName: props.athleteName,
      bibNumber: props.bibNumber,
      nationality: props.nationality,
      stage: props.stage,
      series: props.series,
      details: props.details,
      ruleReferences: props.ruleReferences,
      penalty: props.penalty,
      scoreAmendmentReference: props.scoreAmendmentReference,
      initiatorRole: props.initiatorRole,
      initiatorName: props.initiatorName,
      createdAt: new Date(props.createdAt.getTime()),
    });
  }
}

function validate(props: CreateRangeIncidentReportProps): void {
  for (const [name, value] of [
    ['eventId', props.eventId],
    ['serialNumber', props.serialNumber],
    ['eventName', props.eventName],
    ['details', props.details],
    ['ruleReferences', props.ruleReferences],
    ['initiatorName', props.initiatorName],
  ] as const) {
    requiredText(value, name);
  }
  validDate(props.occurredAt, 'occurredAt');
  validPositiveInteger(props.relayNumber, 'relayNumber');
  validPositiveInteger(props.firingPointNumber, 'firingPointNumber');
  if (!INCIDENT_REPORT_OFFICIAL_ROLES.includes(props.initiatorRole)) {
    throw new Error('initiatorRole is invalid');
  }
}

function validPositiveInteger(value: number | undefined, name: string): void {
  if (value !== undefined && (!Number.isInteger(value) || value < 1)) {
    throw new Error(`${name} must be positive`);
  }
}

function validDate(value: Date | undefined, name: string): Date {
  const date = value ?? new Date();
  if (!Number.isFinite(date.getTime())) throw new Error(`${name} must be valid`);
  return new Date(date.getTime());
}
