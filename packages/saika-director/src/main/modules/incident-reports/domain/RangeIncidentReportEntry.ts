import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText } from '@/main/domain/guards';
import {
  INCIDENT_REPORT_OFFICIAL_ROLES,
  INCIDENT_REPORT_ENTRY_TYPES,
} from '@/shared/ipc/contracts/incidentReports.contract';

export type IncidentReportOfficialRole = (typeof INCIDENT_REPORT_OFFICIAL_ROLES)[number];
export type IncidentReportEntryType = (typeof INCIDENT_REPORT_ENTRY_TYPES)[number];

interface CreateEntryBase {
  reportId: string;
  statement: string;
  officialName: string;
  recordedAt?: Date;
}

interface RangeIncidentReportEntryFields {
  id: string;
  reportId: string;
  type: IncidentReportEntryType;
  officialRole: IncidentReportOfficialRole | null;
  destination: string | null;
  statement: string;
  officialName: string;
  recordedAt: Date;
}

/** Immutable audit entry appended after a Range Incident Report is created. */
export class RangeIncidentReportEntry extends frozenRecord<RangeIncidentReportEntryFields>() {
  private constructor(fields: RangeIncidentReportEntryFields) {
    super(fields);
  }

  static createSignature(
    props: CreateEntryBase & { officialRole: IncidentReportOfficialRole },
  ): RangeIncidentReportEntry {
    if (!INCIDENT_REPORT_OFFICIAL_ROLES.includes(props.officialRole)) {
      throw new Error('officialRole is invalid');
    }
    return this.createEntry('SIGNATURE', props, props.officialRole, null);
  }

  static createForwarding(props: CreateEntryBase & { destination: string }): RangeIncidentReportEntry {
    requiredText(props.destination, 'destination');
    return this.createEntry('FORWARDED', props, null, props.destination.trim());
  }

  static createNote(props: CreateEntryBase): RangeIncidentReportEntry {
    return this.createEntry('NOTE', props, null, null);
  }

  static createVoid(props: CreateEntryBase): RangeIncidentReportEntry {
    return this.createEntry('VOID', props, null, null);
  }

  static reconstruct(props: RangeIncidentReportEntryFields): RangeIncidentReportEntry {
    return new RangeIncidentReportEntry({
      id: props.id,
      reportId: props.reportId,
      type: props.type,
      officialRole: props.officialRole,
      destination: props.destination,
      statement: props.statement,
      officialName: props.officialName,
      recordedAt: new Date(props.recordedAt.getTime()),
    });
  }

  private static createEntry(
    type: IncidentReportEntryType,
    props: CreateEntryBase,
    officialRole: IncidentReportOfficialRole | null,
    destination: string | null,
  ): RangeIncidentReportEntry {
    requiredText(props.reportId, 'reportId');
    requiredText(props.statement, 'statement');
    requiredText(props.officialName, 'officialName');
    const recordedAt = props.recordedAt ?? new Date();
    if (!Number.isFinite(recordedAt.getTime())) throw new Error('recordedAt must be valid');
    return new RangeIncidentReportEntry({
      id: crypto.randomUUID(),
      reportId: props.reportId,
      type,
      officialRole,
      destination,
      statement: props.statement.trim(),
      officialName: props.officialName.trim(),
      recordedAt: new Date(recordedAt.getTime()),
    });
  }
}

export function isRangeIncidentReportVoided(entries: readonly RangeIncidentReportEntry[]): boolean {
  return entries.some((entry) => entry.type === 'VOID');
}
