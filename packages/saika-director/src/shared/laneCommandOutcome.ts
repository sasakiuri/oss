// SPDX-License-Identifier: Apache-2.0

/** How a Lane answered a command: acknowledged it, refused it, or gave no final answer before the deadline. */
export const LANE_COMMAND_STATUSES = ['done', 'error', 'timeout'] as const;
export type LaneCommandStatus = (typeof LANE_COMMAND_STATUSES)[number];

/** The same outcome as the procedure ledgers record it. */
export const LANE_COMMAND_RECORD_STATUSES = ['DONE', 'ERROR', 'TIMEOUT'] as const;
export type LaneCommandRecordStatus = (typeof LANE_COMMAND_RECORD_STATUSES)[number];

/** One Lane's answer to a command. */
export interface LaneCommandOutcome {
  readonly laneId: string;
  readonly status: LaneCommandStatus;
  readonly error?: { readonly code: string; readonly message: string };
  readonly warning?: string;
  readonly acknowledgedAt?: string;
  readonly data?: Readonly<Record<string, unknown>>;
}

/** The ledger spelling of a Lane's answer; a Lane with no answer timed out. */
export function laneCommandRecordStatus(status: LaneCommandStatus | undefined): LaneCommandRecordStatus {
  if (status === 'done') return 'DONE';
  return status === 'error' ? 'ERROR' : 'TIMEOUT';
}
