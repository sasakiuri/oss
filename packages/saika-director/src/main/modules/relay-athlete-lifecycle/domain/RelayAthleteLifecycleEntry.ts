import { frozenRecord } from '@/main/domain/frozenRecord';
import { requiredText } from '@/main/domain/guards';
import {
  RELAY_ATHLETE_LIFECYCLE_PHASES,
  RELAY_ATHLETE_LIFECYCLE_REQUIREMENTS,
  RELAY_ATHLETE_LIFECYCLE_STATES,
  RELAY_ATHLETE_LIFECYCLE_SOURCES,
} from '@/shared/ipc/contracts/relayAthleteLifecycle.contract';

export type RelayAthleteLifecyclePhase = (typeof RELAY_ATHLETE_LIFECYCLE_PHASES)[number];
export type RelayAthleteLifecycleRequirement = (typeof RELAY_ATHLETE_LIFECYCLE_REQUIREMENTS)[number];
export type RelayAthleteLifecycleState = (typeof RELAY_ATHLETE_LIFECYCLE_STATES)[number];
export type RelayAthleteLifecycleSource = (typeof RELAY_ATHLETE_LIFECYCLE_SOURCES)[number];

export interface RelayAthleteLifecycleEntryProps {
  id?: string;
  competitionId: string;
  relayNumber: number;
  laneId: string;
  athleteId: string;
  athleteName: string;
  athleteStartNumber: number;
  phase: RelayAthleteLifecyclePhase;
  requirement: RelayAthleteLifecycleRequirement;
  state: RelayAthleteLifecycleState;
  source: RelayAthleteLifecycleSource;
  statement: string;
  officialName: string;
  recordedAt?: Date;
}

/** The recorded fields of an athlete lifecycle entry. */
type RelayAthleteLifecycleEntryFields = Required<Omit<RelayAthleteLifecycleEntryProps, 'recordedAt'>> & {
  recordedAt: Date;
};

/** Append-only evidence for a single athlete at a firing point. */
export class RelayAthleteLifecycleEntry extends frozenRecord<RelayAthleteLifecycleEntryFields>() {
  private constructor(fields: RelayAthleteLifecycleEntryFields) {
    super(fields);
  }

  static create(props: RelayAthleteLifecycleEntryProps): RelayAthleteLifecycleEntry {
    if (!Number.isInteger(props.relayNumber) || props.relayNumber < 1) {
      throw new Error('relayNumber must be a positive integer');
    }
    if (!Number.isInteger(props.athleteStartNumber) || props.athleteStartNumber < 1) {
      throw new Error('athleteStartNumber must be a positive integer');
    }
    if (!RELAY_ATHLETE_LIFECYCLE_PHASES.includes(props.phase)) throw new Error('phase is invalid');
    if (!RELAY_ATHLETE_LIFECYCLE_REQUIREMENTS.includes(props.requirement)) throw new Error('requirement is invalid');
    if (!RELAY_ATHLETE_LIFECYCLE_STATES.includes(props.state)) throw new Error('state is invalid');
    if (!RELAY_ATHLETE_LIFECYCLE_SOURCES.includes(props.source)) throw new Error('source is invalid');
    if (phaseForRequirement[props.requirement] !== props.phase) {
      throw new Error(`${props.requirement} must use ${phaseForRequirement[props.requirement]}`);
    }
    const recordedAt = props.recordedAt ?? new Date();
    if (!Number.isFinite(recordedAt.getTime())) throw new Error('recordedAt must be valid');

    return new RelayAthleteLifecycleEntry({
      id: props.id ? requiredText(props.id, 'id') : crypto.randomUUID(),
      competitionId: requiredText(props.competitionId, 'competitionId'),
      relayNumber: props.relayNumber,
      laneId: requiredText(props.laneId, 'laneId'),
      athleteId: requiredText(props.athleteId, 'athleteId'),
      athleteName: requiredText(props.athleteName, 'athleteName'),
      athleteStartNumber: props.athleteStartNumber,
      phase: props.phase,
      requirement: props.requirement,
      state: props.state,
      source: props.source,
      statement: requiredText(props.statement, 'statement'),
      officialName: requiredText(props.officialName, 'officialName'),
      recordedAt: new Date(recordedAt.getTime()),
    });
  }

  static reconstruct(props: RelayAthleteLifecycleEntryFields) {
    return RelayAthleteLifecycleEntry.create(props);
  }
}

export const phaseForRequirement = {
  ATHLETE_IDENTITY_BIB_VERIFIED: 'PRE_RELAY',
  EQUIPMENT_APPROVAL_VERIFIED: 'PRE_RELAY',
  FIREARM_UNLOADED_SAFETY_FLAG_VERIFIED: 'POST_RELAY',
  PRINTOUT_ATHLETE_SIGNED: 'POST_RELAY',
  PRINTOUT_OFFICIAL_INITIALLED: 'POST_RELAY',
  ATHLETE_RELEASED: 'POST_RELAY',
} as const satisfies Record<RelayAthleteLifecycleRequirement, RelayAthleteLifecyclePhase>;
