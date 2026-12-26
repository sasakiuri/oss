// SPDX-License-Identifier: Apache-2.0
export const LANE_INTERRUPTION_STATUSES = ['PAUSED', 'RESUME_PENDING', 'SIGHTING', 'RUNNING_MATCH'] as const;

export type LaneInterruptionStatus = (typeof LANE_INTERRUPTION_STATUSES)[number];

/** The interruption holds the clock until any scheduled resume takes effect. */
export function isInterruptionStopped(
  status: LaneInterruptionStatus | undefined,
): status is 'PAUSED' | 'RESUME_PENDING' {
  return status === 'PAUSED' || status === 'RESUME_PENDING';
}
