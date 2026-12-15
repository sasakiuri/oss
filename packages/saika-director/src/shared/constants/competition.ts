/** Extensible competition type identifier (for example AR60 or BR60S). */
export type EventType = string;

/**
 * Unified competition phase.
 *
 * Represents qualification and final rounds with one state machine.
 */
export const LANE_PHASES = [
  'IDLE', // Initial state.
  'ACTIVE', // Timer running and shots being recorded.
  'SHOT_COMPLETE', // Shot mode: waiting to start the next shot.
  'SERIES_COMPLETE', // Series complete; waiting for the next action.
  'STAGE_ENTERED', // New stage entered; waiting for Match.
  'SHOOTOFF', // Resolving a final-round tie.
  'FINISHED', // Competition complete.
] as const;
export type LanePhase = (typeof LANE_PHASES)[number];
