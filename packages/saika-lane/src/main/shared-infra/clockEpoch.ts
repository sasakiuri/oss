// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';

/** Samples from an earlier Lane process cannot establish elapsed time in this one. */
export const laneClockEpoch = randomUUID();
