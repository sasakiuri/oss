import { frozenRecord } from '@/main/domain/frozenRecord';
import { lifecycleStatus } from '@/shared/procedureLifecycle';
import { QUALIFICATION_MALFUNCTION_LIFECYCLE } from '@/shared/qualificationMalfunctionLifecycle';
import { deepFreeze } from '@/main/domain/freeze';
import type {
  QualificationMalfunctionCapability,
  QualificationMalfunctionClaimAssessment,
  QualificationMalfunctionClassification,
  RulePackIdentity,
} from '@sasakiuri/saika-rules';
import {
  nonNegativeInteger,
  optionalNonNegativeInteger,
  optionalPositiveInteger,
  optionalText,
  positiveInteger,
  requiredText,
  validDate,
} from '@/main/domain/guards';
import {
  QUALIFICATION_MALFUNCTION_REPORT_SOURCES,
  QUALIFICATION_MALFUNCTION_CLAIM_MODES,
  QUALIFICATION_MALFUNCTION_OFFICIAL_ROLES,
  QUALIFICATION_MALFUNCTION_ENTRY_TYPES,
  QUALIFICATION_MALFUNCTION_REMEDIES,
} from '@/shared/ipc/contracts/qualificationMalfunctions.contract';

export type QualificationMalfunctionReportSource = (typeof QUALIFICATION_MALFUNCTION_REPORT_SOURCES)[number];
export type QualificationMalfunctionClaimMode = (typeof QUALIFICATION_MALFUNCTION_CLAIM_MODES)[number];
export type QualificationMalfunctionOfficialRole = (typeof QUALIFICATION_MALFUNCTION_OFFICIAL_ROLES)[number];
export type QualificationMalfunctionEntryType = (typeof QUALIFICATION_MALFUNCTION_ENTRY_TYPES)[number];
export type QualificationMalfunctionRemedy = (typeof QUALIFICATION_MALFUNCTION_REMEDIES)[number];
export type QualificationMalfunctionStatus =
  | 'OPEN'
  | 'INSPECTED'
  | 'CLASSIFIED'
  | 'REPAIRING'
  | 'REPAIRED'
  | 'RECOVERY_AUTHORIZED'
  | 'EXECUTED'
  | 'SETTLED'
  | 'COMPLETED'
  | 'VOID';

/** The recorded facts of a Qualification malfunction case. */
interface QualificationMalfunctionCaseFields {
  readonly id: string;
  readonly competitionId: string;
  readonly eventId: string;
  readonly competitionTypeId: string;
  readonly rulePackIdentity: RulePackIdentity | null;
  readonly policySnapshot: QualificationMalfunctionCapability;
  readonly participantId: string;
  readonly participantNameSnapshot: string;
  readonly startNumberSnapshot: string | null;
  readonly laneId: string;
  readonly laneChannelSnapshot: number;
  readonly relayNumberSnapshot: number;
  readonly reportSource: QualificationMalfunctionReportSource;
  readonly sourceSignalId: string | null;
  readonly claimMode: QualificationMalfunctionClaimMode;
  readonly phase: 'SIGHTING' | 'MATCH';
  readonly stageId: string | null;
  readonly stageIndex: number;
  readonly seriesIndex: number;
  readonly seriesShotLimit: number | null;
  readonly recordedShots: number;
  readonly timedTargetProgramId: string | null;
  readonly exposureIndex: number | null;
  readonly laneSessionId: string | null;
  readonly laneSnapshotCapturedAt: Date | null;
  readonly exceptionalMatchPart: 1 | 2 | null;
  readonly existingClaimsInScope: number;
  readonly existingClaimsInPart: number | null;
  readonly claimAssessment: QualificationMalfunctionClaimAssessment;
  readonly summary: string;
  readonly openedBy: string;
  readonly occurredAt: Date;
  readonly createdAt: Date;
}

/** The facts a new case records; `create` fills the optional ones with null or the current time. */
type CreateQualificationMalfunctionCaseProps = Omit<QualificationMalfunctionCaseFields, OptionalCaseField> &
  Partial<Pick<QualificationMalfunctionCaseFields, OptionalCaseField>>;
type OptionalCaseField =
  | 'id'
  | 'rulePackIdentity'
  | 'startNumberSnapshot'
  | 'sourceSignalId'
  | 'stageId'
  | 'seriesShotLimit'
  | 'timedTargetProgramId'
  | 'exposureIndex'
  | 'laneSessionId'
  | 'laneSnapshotCapturedAt'
  | 'exceptionalMatchPart'
  | 'existingClaimsInPart'
  | 'occurredAt'
  | 'createdAt';

export class QualificationMalfunctionCase extends frozenRecord<QualificationMalfunctionCaseFields>() {
  private constructor(fields: QualificationMalfunctionCaseFields) {
    super(fields);
  }

  static create(props: CreateQualificationMalfunctionCaseProps): QualificationMalfunctionCase {
    if (!QUALIFICATION_MALFUNCTION_REPORT_SOURCES.includes(props.reportSource)) {
      throw new Error('Qualification malfunction report source is invalid');
    }
    if (!QUALIFICATION_MALFUNCTION_CLAIM_MODES.includes(props.claimMode)) {
      throw new Error('Qualification malfunction claim mode is invalid');
    }
    if (props.claimMode === 'CLAIM' && !props.claimAssessment.allowed) {
      throw new Error(`Qualification malfunction claim is not available: ${props.claimAssessment.reason}`);
    }
    const seriesShotLimit = optionalPositiveInteger(props.seriesShotLimit, 'seriesShotLimit');
    const recordedShots = nonNegativeInteger(props.recordedShots, 'recordedShots');
    if (seriesShotLimit !== null && recordedShots > seriesShotLimit) {
      throw new Error('recordedShots cannot exceed the series shot limit');
    }
    const exposureIndex = optionalNonNegativeInteger(props.exposureIndex, 'exposureIndex');
    const timedTargetProgramId = optionalText(props.timedTargetProgramId);
    if (exposureIndex !== null && !timedTargetProgramId) {
      throw new Error('An exposure index requires a timed-target program');
    }
    const exceptionalMatchPart = props.exceptionalMatchPart ?? null;
    if (exceptionalMatchPart !== null && props.phase !== 'MATCH') {
      throw new Error('An exceptional match part is only valid in MATCH');
    }
    const existingClaimsInPart = optionalNonNegativeInteger(props.existingClaimsInPart, 'existingClaimsInPart');
    if ((exceptionalMatchPart === null) !== (existingClaimsInPart === null)) {
      throw new Error('Exceptional match part and existing part claims must be recorded together');
    }
    if ((props.reportSource === 'LANE_SIGNAL') !== Boolean(props.laneSnapshotCapturedAt)) {
      throw new Error('Only a Lane signal may carry a live Lane snapshot timestamp');
    }
    const sourceSignalId = optionalText(props.sourceSignalId);
    if ((props.reportSource === 'LANE_SIGNAL') !== Boolean(sourceSignalId)) {
      throw new Error('A Lane signal case requires one source signal; a manual case must not carry one');
    }

    return new QualificationMalfunctionCase({
      id: props.id ?? crypto.randomUUID(),
      competitionId: requiredText(props.competitionId, 'competitionId'),
      eventId: requiredText(props.eventId, 'eventId'),
      competitionTypeId: requiredText(props.competitionTypeId, 'competitionTypeId'),
      rulePackIdentity: copyRulePackIdentity(props.rulePackIdentity ?? null),
      policySnapshot: immutableCopy(props.policySnapshot),
      participantId: requiredText(props.participantId, 'participantId'),
      participantNameSnapshot: requiredText(props.participantNameSnapshot, 'participantNameSnapshot'),
      startNumberSnapshot: optionalText(props.startNumberSnapshot),
      laneId: requiredText(props.laneId, 'laneId'),
      laneChannelSnapshot: positiveInteger(props.laneChannelSnapshot, 'laneChannelSnapshot'),
      relayNumberSnapshot: positiveInteger(props.relayNumberSnapshot, 'relayNumberSnapshot'),
      reportSource: props.reportSource,
      sourceSignalId,
      claimMode: props.claimMode,
      phase: props.phase,
      stageId: optionalText(props.stageId),
      stageIndex: nonNegativeInteger(props.stageIndex, 'stageIndex'),
      seriesIndex: nonNegativeInteger(props.seriesIndex, 'seriesIndex'),
      seriesShotLimit,
      recordedShots,
      timedTargetProgramId,
      exposureIndex,
      laneSessionId: optionalText(props.laneSessionId),
      laneSnapshotCapturedAt: props.laneSnapshotCapturedAt
        ? validDate(props.laneSnapshotCapturedAt, 'laneSnapshotCapturedAt')
        : null,
      exceptionalMatchPart,
      existingClaimsInScope: nonNegativeInteger(props.existingClaimsInScope, 'existingClaimsInScope'),
      existingClaimsInPart,
      claimAssessment: immutableCopy(props.claimAssessment),
      summary: requiredText(props.summary, 'summary'),
      openedBy: requiredText(props.openedBy, 'openedBy'),
      occurredAt: validDate(props.occurredAt ?? new Date(), 'occurredAt'),
      createdAt: validDate(props.createdAt ?? new Date(), 'createdAt'),
    });
  }

  static reconstruct(
    props: CreateQualificationMalfunctionCaseProps & { id: string; createdAt: Date },
  ): QualificationMalfunctionCase {
    return QualificationMalfunctionCase.create(props);
  }
}

interface QualificationMalfunctionEntryFields {
  readonly id: string;
  readonly caseId: string;
  readonly type: QualificationMalfunctionEntryType;
  readonly statement: string;
  readonly officialName: string;
  readonly officialRole: QualificationMalfunctionOfficialRole;
  readonly ruleReference: string | null;
  readonly classification: QualificationMalfunctionClassification | null;
  readonly causeCode: string | null;
  readonly remedy: QualificationMalfunctionRemedy | null;
  readonly shotsToFire: number | null;
  readonly repairSeconds: number | null;
  readonly artifactId: string | null;
  readonly occurredAt: Date;
  readonly recordedAt: Date;
}

export class QualificationMalfunctionEntry extends frozenRecord<QualificationMalfunctionEntryFields>() {
  private constructor(fields: QualificationMalfunctionEntryFields) {
    super(fields);
  }

  static create(props: {
    id?: string;
    caseId: string;
    type: QualificationMalfunctionEntryType;
    statement: string;
    officialName: string;
    officialRole: QualificationMalfunctionOfficialRole;
    ruleReference?: string | null;
    classification?: QualificationMalfunctionClassification | null;
    causeCode?: string | null;
    remedy?: QualificationMalfunctionRemedy | null;
    shotsToFire?: number | null;
    repairSeconds?: number | null;
    artifactId?: string | null;
    occurredAt?: Date;
    recordedAt?: Date;
  }): QualificationMalfunctionEntry {
    if (!QUALIFICATION_MALFUNCTION_ENTRY_TYPES.includes(props.type)) {
      throw new Error('Qualification malfunction entry type is invalid');
    }
    if (!QUALIFICATION_MALFUNCTION_OFFICIAL_ROLES.includes(props.officialRole)) {
      throw new Error('Qualification malfunction official role is invalid');
    }
    if (props.remedy && !QUALIFICATION_MALFUNCTION_REMEDIES.includes(props.remedy)) {
      throw new Error('Qualification malfunction remedy is invalid');
    }
    const classification = props.classification ?? null;
    const causeCode = optionalText(props.causeCode);
    const remedy = props.remedy ?? null;
    const shotsToFire = optionalNonNegativeInteger(props.shotsToFire, 'shotsToFire');
    const repairSeconds = optionalPositiveInteger(props.repairSeconds, 'repairSeconds');
    if (props.type === 'CLASSIFIED' && (!classification || !causeCode)) {
      throw new Error('A classification entry requires a classification and cause code');
    }
    if (props.type !== 'CLASSIFIED' && (classification || causeCode)) {
      throw new Error('Only a classification entry may include a classification and cause code');
    }
    if (props.type === 'REMEDY_AUTHORIZED' && (!remedy || shotsToFire === null)) {
      throw new Error('A remedy authorization requires a remedy and shots-to-fire value');
    }
    if (props.type !== 'REMEDY_AUTHORIZED' && (remedy || shotsToFire !== null)) {
      throw new Error('Only a remedy authorization may include a remedy and shots-to-fire value');
    }
    if (props.type === 'REPAIR_EXTENDED' && repairSeconds === null) {
      throw new Error('A repair extension requires a positive duration');
    }
    if (props.type !== 'REPAIR_EXTENDED' && repairSeconds !== null) {
      throw new Error('Only a repair extension may include repair seconds');
    }
    const artifactId = optionalText(props.artifactId);
    if (props.type === 'SCORE_REOPENED' && !['RTS_OFFICER', 'JURY_MEMBER'].includes(props.officialRole))
      throw new Error('Only RTS or Jury may reopen settled scoring');
    if (
      (props.type === 'EXECUTION_RECORDED' || props.type === 'SCORE_SETTLED' || props.type === 'SCORE_REOPENED') &&
      !artifactId
    ) {
      throw new Error(`${props.type} requires an immutable artifact reference`);
    }

    return new QualificationMalfunctionEntry({
      id: props.id ?? crypto.randomUUID(),
      caseId: requiredText(props.caseId, 'caseId'),
      type: props.type,
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      officialRole: props.officialRole,
      ruleReference: optionalText(props.ruleReference),
      classification,
      causeCode,
      remedy,
      shotsToFire,
      repairSeconds,
      artifactId,
      occurredAt: validDate(props.occurredAt ?? new Date(), 'occurredAt'),
      recordedAt: validDate(props.recordedAt ?? new Date(), 'recordedAt'),
    });
  }

  static reconstruct(
    props: Parameters<typeof QualificationMalfunctionEntry.create>[0] & { id: string; recordedAt: Date },
  ): QualificationMalfunctionEntry {
    return QualificationMalfunctionEntry.create(props);
  }
}

export function qualificationMalfunctionStatus(
  entries: readonly QualificationMalfunctionEntry[],
): QualificationMalfunctionStatus {
  return lifecycleStatus(QUALIFICATION_MALFUNCTION_LIFECYCLE, 'OPEN', entries);
}

export function latestQualificationMalfunctionClassification(
  entries: readonly QualificationMalfunctionEntry[],
): QualificationMalfunctionClassification | null {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const classification = entries[index]?.classification;
    if (classification) return classification;
  }
  return null;
}

function copyRulePackIdentity(identity: RulePackIdentity | null): RulePackIdentity | null {
  return identity ? immutableCopy(identity) : null;
}

function immutableCopy<T>(value: T): T {
  return deepFreeze(structuredClone(value));
}
