import type { FinalOperationShootOffUnit } from './FinalOperationShootOffUnit';

/**
 * The scoring snapshot a SHOOT_OFF_STARTED entry keeps. Rounds started before the snapshot existed have no metadata
 * or lack its fields; their units and shot count are derived from the eligible Lanes and the script.
 */
export interface ShootOffStartedMetadata {
  readonly checkpointStepId?: string;
  readonly shotsPerLane?: number;
  readonly units?: readonly FinalOperationShootOffUnit[];
}

export interface ShootOffUnitScore {
  readonly unitId: string;
  readonly label: string;
  readonly laneIds: readonly string[];
  readonly scoreX10: number;
}

export interface ShootOffRoundShot {
  readonly laneId: string;
  readonly shotId: string;
  readonly scoreX10: number;
  readonly sourceScoreX10?: number;
}

/**
 * The outcome a SHOOT_OFF_ROUND_CLOSED entry keeps: the unique lowest unit, or the units that remain tied. An outcome
 * recorded before scoring units existed names Lanes only; its Lanes are read as one-Lane units.
 */
export interface ShootOffRoundClosedMetadata {
  readonly minimumScoreX10?: number;
  readonly eliminatedUnitId: string | null;
  readonly eliminatedUnitLabel: string | null;
  readonly eliminatedLaneIds: readonly string[];
  readonly eliminatedLaneId: string | null;
  readonly remainingTiedUnitIds: readonly string[];
  readonly remainingTiedLaneIds: readonly string[];
  readonly unitScores: readonly ShootOffUnitScore[];
  readonly shotsPerLane?: number;
  readonly shots?: readonly ShootOffRoundShot[];
}
