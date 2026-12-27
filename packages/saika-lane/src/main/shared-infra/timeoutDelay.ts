// SPDX-License-Identifier: Apache-2.0
// Node schedules delays above its signed 32-bit limit after just one millisecond.
const maximumDelayMs = 2_147_483_647;

/** One bounded wait. Recheck the absolute deadline on wakeup, including after a clock adjustment. */
export function timeoutDelay(deadlineMs: number, nowMs: number): number {
  if (!Number.isFinite(deadlineMs)) throw new Error('Invalid timer deadline');
  return Math.min(maximumDelayMs, Math.max(0, deadlineMs - nowMs));
}
