// SPDX-License-Identifier: Apache-2.0
export function formatClockMetric(value: number | null): string {
  return value === null ? 'n/a' : `${value >= 0 ? '+' : ''}${value.toFixed(1)} ms`;
}

export function estimateRemainingSeconds(
  timer: { timerStartAt: string; timerDurationSeconds: number } | undefined,
): number {
  if (!timer) return 0;
  const elapsedSeconds = Math.max(0, Math.floor((Date.now() - Date.parse(timer.timerStartAt)) / 1000));
  return Math.max(0, timer.timerDurationSeconds - elapsedSeconds);
}
