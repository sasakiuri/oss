/** A Lane's firing point and its live state for one competition, as the MQTT control state last reported them. */
export interface QualificationMalfunctionLaneState {
  readonly firingPointNumber: number | null;
  /** The athlete the Lane is assigned for the competition, if any. */
  readonly participantId: string | null;
  /** The Lane's position in the competition; null when it reports no state for the competition. */
  readonly stageIndex: number | null;
  readonly seriesIndex: number | null;
  readonly recordedShots: number | null;
}

/** Read-only boundary for the live state of the Lanes Director controls. */
export interface IQualificationMalfunctionLaneSource {
  /** The Lane's live state for the competition, or null when Director has not seen the Lane. */
  find(laneId: string, competitionId: string): QualificationMalfunctionLaneState | null;
}
