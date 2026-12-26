// SPDX-License-Identifier: Apache-2.0

/** This Lane's saved identity. Reading it neither reads nor rewrites settings.json. */
export interface LaneIdentity {
  /** The Lane ID; empty until the settings have been loaded once. */
  laneId(): string;
  /** The saved Lane Alias, when one is stored. */
  laneAlias(): string | undefined;
  /** The saved Lane number, when one is stored. */
  laneNumber(): number | undefined;
}
