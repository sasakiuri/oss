// SPDX-License-Identifier: Apache-2.0
/** A Lane reports its hardware every 60 seconds; a report older than two missed reports plus 30 seconds is stale. */
export const LANE_REPORT_FRESH_MS = 150_000;
