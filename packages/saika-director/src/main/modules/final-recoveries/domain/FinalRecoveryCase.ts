import { frozenRecord } from '@/main/domain/frozenRecord';
import type { FinalRecoveryAllowanceSubject } from './FinalRecoveryAuthorizationPolicy';
import { optionalNonNegativeInteger, optionalText, requiredText, validDate } from '@/main/domain/guards';
import { FINAL_RECOVERY_LIFECYCLE } from '@/shared/finalRecoveryLifecycle';
import { lifecycleStatus } from '@/shared/procedureLifecycle';
import {
  FINAL_RECOVERY_PROCEDURE_PROFILES,
  FINAL_RECOVERY_INCIDENT_TYPES,
  FINAL_RECOVERY_PHASES,
  FINAL_RECOVERY_ENTRY_TYPES,
  FINAL_RECOVERY_CLASSIFICATIONS,
  FINAL_RECOVERY_REMEDIES,
} from '@/shared/ipc/contracts/finalRecoveries.contract';

export type FinalRecoveryProcedureProfile = (typeof FINAL_RECOVERY_PROCEDURE_PROFILES)[number];
export type FinalRecoveryIncidentType = (typeof FINAL_RECOVERY_INCIDENT_TYPES)[number];
export type FinalRecoveryPhase = (typeof FINAL_RECOVERY_PHASES)[number];
export type FinalRecoveryEntryType = (typeof FINAL_RECOVERY_ENTRY_TYPES)[number];
export type FinalRecoveryClassification = (typeof FINAL_RECOVERY_CLASSIFICATIONS)[number];
export type FinalRecoveryRemedy = (typeof FINAL_RECOVERY_REMEDIES)[number];
export type FinalRecoveryStatus =
  'OPEN' | 'STOPPED' | 'RULING_RECORDED' | 'RECOVERY_AUTHORIZED' | 'RESUMED' | 'COMPLETED' | 'VOID';

/** The recorded facts of a Final recovery case. */
interface FinalRecoveryCaseFields {
  readonly id: string;
  readonly competitionId: string;
  readonly eventId: string | null;
  readonly finalRunId: string | null;
  readonly scriptStepId: string | null;
  readonly scriptStepSnapshot: string | null;
  readonly procedureProfile: FinalRecoveryProcedureProfile;
  readonly incidentType: FinalRecoveryIncidentType;
  readonly phase: FinalRecoveryPhase;
  readonly affectedLaneIds: readonly string[];
  readonly summary: string;
  readonly openedBy: string;
  readonly occurredAt: Date;
  readonly createdAt: Date;
  readonly allowanceSubject: FinalRecoveryAllowanceSubject | null;
}

/** The facts a new case records; `create` fills the optional ones with null or the current time. */
type CreateFinalRecoveryCaseProps = Omit<FinalRecoveryCaseFields, OptionalCaseField> &
  Partial<Pick<FinalRecoveryCaseFields, OptionalCaseField>>;
type OptionalCaseField =
  | 'id'
  | 'eventId'
  | 'finalRunId'
  | 'scriptStepId'
  | 'scriptStepSnapshot'
  | 'occurredAt'
  | 'createdAt'
  | 'allowanceSubject';

export class FinalRecoveryCase extends frozenRecord<FinalRecoveryCaseFields>() {
  private constructor(fields: FinalRecoveryCaseFields) {
    super({ ...fields, affectedLaneIds: Object.freeze(fields.affectedLaneIds) });
  }

  static create(props: CreateFinalRecoveryCaseProps): FinalRecoveryCase {
    if (!FINAL_RECOVERY_PROCEDURE_PROFILES.includes(props.procedureProfile)) {
      throw new Error('Final recovery procedure profile is invalid');
    }
    if (!FINAL_RECOVERY_INCIDENT_TYPES.includes(props.incidentType))
      throw new Error('Final recovery incident type is invalid');
    if (!FINAL_RECOVERY_PHASES.includes(props.phase)) throw new Error('Final recovery phase is invalid');
    const laneIds = props.affectedLaneIds.map((value) => requiredText(value, 'affectedLaneId'));
    if (new Set(laneIds).size !== laneIds.length) throw new Error('Affected Lane IDs must be unique');
    return new FinalRecoveryCase({
      id: props.id ?? crypto.randomUUID(),
      competitionId: requiredText(props.competitionId, 'competitionId'),
      eventId: optionalText(props.eventId),
      finalRunId: optionalText(props.finalRunId),
      scriptStepId: optionalText(props.scriptStepId),
      scriptStepSnapshot: optionalText(props.scriptStepSnapshot),
      procedureProfile: props.procedureProfile,
      incidentType: props.incidentType,
      phase: props.phase,
      affectedLaneIds: [...laneIds],
      summary: requiredText(props.summary, 'summary'),
      openedBy: requiredText(props.openedBy, 'openedBy'),
      occurredAt: validDate(props.occurredAt ?? new Date(), 'occurredAt'),
      createdAt: validDate(props.createdAt ?? new Date(), 'createdAt'),
      allowanceSubject: normalizeSubject(props.allowanceSubject),
    });
  }

  static reconstruct(props: CreateFinalRecoveryCaseProps & { id: string; createdAt: Date }): FinalRecoveryCase {
    return FinalRecoveryCase.create(props);
  }
}

export class FinalRecoveryEntry {
  private constructor(
    readonly id: string,
    readonly caseId: string,
    readonly type: FinalRecoveryEntryType,
    readonly statement: string,
    readonly officialName: string,
    readonly ruleReference: string | null,
    readonly classification: FinalRecoveryClassification | null,
    readonly remedy: FinalRecoveryRemedy | null,
    readonly remainingTimeSeconds: number | null,
    readonly grantedTimeSeconds: number | null,
    readonly shotCount: number | null,
    readonly occurredAt: Date,
    readonly recordedAt: Date,
  ) {
    Object.freeze(this);
  }

  static create(props: {
    id?: string;
    caseId: string;
    type: FinalRecoveryEntryType;
    statement: string;
    officialName: string;
    ruleReference?: string | null;
    classification?: FinalRecoveryClassification | null;
    remedy?: FinalRecoveryRemedy | null;
    remainingTimeSeconds?: number | null;
    grantedTimeSeconds?: number | null;
    shotCount?: number | null;
    occurredAt?: Date;
    recordedAt?: Date;
  }): FinalRecoveryEntry {
    if (!FINAL_RECOVERY_ENTRY_TYPES.includes(props.type)) throw new Error('Final recovery entry type is invalid');
    if (props.classification && !FINAL_RECOVERY_CLASSIFICATIONS.includes(props.classification)) {
      throw new Error('Final recovery classification is invalid');
    }
    if (props.remedy && !FINAL_RECOVERY_REMEDIES.includes(props.remedy))
      throw new Error('Final recovery remedy is invalid');
    const classification = props.classification ?? null;
    const remedy = props.remedy ?? null;
    if (props.type === 'JURY_RULING' && !classification) throw new Error('A Jury ruling requires a classification');
    if (props.type !== 'JURY_RULING' && classification)
      throw new Error('Only a Jury ruling may include a classification');
    if (props.type === 'REMEDY_AUTHORIZED' && !remedy) throw new Error('A recovery authorization requires a remedy');
    if (props.type !== 'REMEDY_AUTHORIZED' && remedy)
      throw new Error('Only a recovery authorization may include a remedy');
    if (props.type !== 'REMEDY_AUTHORIZED' && (props.grantedTimeSeconds != null || props.shotCount != null)) {
      throw new Error('Granted time and shot count belong to a recovery authorization');
    }
    return new FinalRecoveryEntry(
      props.id ?? crypto.randomUUID(),
      requiredText(props.caseId, 'caseId'),
      props.type,
      requiredText(props.statement, 'statement'),
      requiredText(props.officialName, 'officialName'),
      optionalText(props.ruleReference),
      classification,
      remedy,
      optionalNonNegativeInteger(props.remainingTimeSeconds, 'remainingTimeSeconds'),
      optionalNonNegativeInteger(props.grantedTimeSeconds, 'grantedTimeSeconds'),
      optionalNonNegativeInteger(props.shotCount, 'shotCount'),
      validDate(props.occurredAt ?? new Date(), 'occurredAt'),
      validDate(props.recordedAt ?? new Date(), 'recordedAt'),
    );
  }

  static reconstruct(
    props: Parameters<typeof FinalRecoveryEntry.create>[0] & { id: string; recordedAt: Date },
  ): FinalRecoveryEntry {
    return FinalRecoveryEntry.create(props);
  }
}

export function finalRecoveryStatus(entries: readonly FinalRecoveryEntry[]): FinalRecoveryStatus {
  return lifecycleStatus(FINAL_RECOVERY_LIFECYCLE, 'OPEN', entries);
}

function normalizeSubject(
  subject: FinalRecoveryAllowanceSubject | null | undefined,
): FinalRecoveryAllowanceSubject | null {
  if (!subject) return null;
  if (subject.kind !== 'ATHLETE' && subject.kind !== 'TEAM')
    throw new Error('Invalid recovery allowance identity kind');
  return Object.freeze({
    kind: subject.kind,
    key: requiredText(subject.key, 'Allowance identity'),
    description: requiredText(subject.description, 'Allowance identity description'),
  });
}
