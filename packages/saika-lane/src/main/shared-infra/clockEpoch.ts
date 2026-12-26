// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';

/** Samples from an earlier Lane process cannot establish elapsed time in this one. */
export const laneClockEpoch = randomUUID();
