import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText, optionalText } from '@/main/domain/guards';
import {
  RELAY_READINESS_PHASES,
  RELAY_READINESS_REQUIREMENTS,
  RELAY_READINESS_STATES,
  RELAY_READINESS_SOURCES,
} from '@/shared/ipc/contracts/relayReadiness.contract';

export type RelayReadinessPhase = (typeof RELAY_READINESS_PHASES)[number];
export type RelayReadinessOperationalPhase = Exclude<RelayReadinessPhase, 'RELAY'>;
export type RelayReadinessRequirement = (typeof RELAY_READINESS_REQUIREMENTS)[number];
export type RelayReadinessState = (typeof RELAY_READINESS_STATES)[number];
export type RelayReadinessSource = (typeof RELAY_READINESS_SOURCES)[number];

export interface RelayReadinessEntryProps {
  id?: string;
  competitionId: string;
  relayNumber: number;
  laneId?: string | null;
  phase: RelayReadinessPhase;
  requirement: RelayReadinessRequirement;
  state: RelayReadinessState;
  source: RelayReadinessSource;
  statement: string;
  officialName: string;
  recordedAt?: Date;
}

/** The recorded fields of a readiness entry. */
type RelayReadinessEntryFields = Required<Omit<RelayReadinessEntryProps, 'laneId' | 'recordedAt'>> & {
  laneId: string | null;
  recordedAt: Date;
};

/** Immutable confirmation or revocation. Corrections are new entries, never updates. */
export class RelayReadinessEntry extends frozenRecord<RelayReadinessEntryFields>() {
  private constructor(fields: RelayReadinessEntryFields) {
    super(fields);
  }

  static create(props: RelayReadinessEntryProps): RelayReadinessEntry {
    const laneId = optionalText(props.laneId);
    if (!Number.isInteger(props.relayNumber) || props.relayNumber < 1) {
      throw new Error('relayNumber must be a positive integer');
    }
    if (!RELAY_READINESS_PHASES.includes(props.phase)) throw new Error('phase is invalid');
    if (!RELAY_READINESS_REQUIREMENTS.includes(props.requirement)) throw new Error('requirement is invalid');
    if (!RELAY_READINESS_STATES.includes(props.state)) throw new Error('state is invalid');
    if (!RELAY_READINESS_SOURCES.includes(props.source)) throw new Error('source is invalid');
    const laneScoped = isLaneScopedReadinessRequirement(props.requirement);
    if (laneScoped && !laneId) throw new Error(`${props.requirement} must identify a lane`);
    if (!laneScoped && laneId)
      throw new Error(`${props.requirement} is a relay-wide confirmation and must not identify a lane`);
    if ((props.phase === 'RELAY') !== isRelayPhaseRequirement(props.requirement)) {
      throw new Error(
        `${props.requirement} must use the ${isRelayPhaseRequirement(props.requirement) ? 'RELAY' : 'operational'} phase`,
      );
    }
    const recordedAt = props.recordedAt ?? new Date();
    if (!Number.isFinite(recordedAt.getTime())) throw new Error('recordedAt must be valid');

    return new RelayReadinessEntry({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      competitionId: requiredText(props.competitionId, 'competitionId'),
      relayNumber: props.relayNumber,
      laneId,
      phase: props.phase,
      requirement: props.requirement,
      state: props.state,
      source: props.source,
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      recordedAt: new Date(recordedAt.getTime()),
    });
  }

  static reconstruct(props: RelayReadinessEntryFields): RelayReadinessEntry {
    return RelayReadinessEntry.create(props);
  }
}

export function isLaneScopedReadinessRequirement(requirement: RelayReadinessRequirement): boolean {
  return [
    'TARGET_MODE_CONFIRMED',
    'TARGET_WHITE_SURFACE_CLEAR',
    'TARGET_FRAME_MARKS_INDICATED',
    'CONTROL_SHEET_RENEWED',
    'BACKING_MATERIAL_CLEAR',
  ].includes(requirement);
}

export function isRelayPhaseRequirement(requirement: RelayReadinessRequirement): boolean {
  return [
    'RANGE_EQUIPMENT_READY',
    'BACKUP_MEMORY_READY',
    'TARGET_WHITE_SURFACE_CLEAR',
    'TARGET_FRAME_MARKS_INDICATED',
    'CONTROL_SHEET_RENEWED',
    'BACKING_MATERIAL_CLEAR',
  ].includes(requirement);
}
