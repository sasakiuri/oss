// SPDX-License-Identifier: Apache-2.0
/**
 * Phase — Competition phase value object
 *
 * A literal type representing the current phase in the competition state machine.
 *
 * - IDLE: Initial state (not started)
 * - ACTIVE: Shooting in progress (sighting or match)
 * - SERIES_COMPLETE: Series complete (waiting for next series or stage transition)
 * - SERIES_ENTERED: Entered next series (within same stage, waiting to start)
 * - STAGE_ENTERED: Entered new stage (waiting to start)
 * - FINISHED: Competition finished
 */
export type Phase = (typeof PHASE_VALUES)[number];

/** The Phase values, also for the Zod schemas. */
export const PHASE_VALUES = [
  'IDLE',
  'ACTIVE',
  'SERIES_COMPLETE',
  'SERIES_ENTERED',
  'STAGE_ENTERED',
  'FINISHED',
] as const;
