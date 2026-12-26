// SPDX-License-Identifier: Apache-2.0
/**
 * Passes each uncaught main-process exception to `record`, including an unhandled rejection that Node raises as one.
 * It observes only: the application's own handling of the failure, or Electron's default error dialog, is unchanged.
 * A failure inside `record` is ignored so that it does not replace the original failure.
 */
export function recordCrashes(record: (origin: string, error: unknown) => void): () => void {
  const monitor = (error: unknown, origin: string) => {
    try {
      record(origin, error);
    } catch {
      // The crash itself is still reported by the application's handling.
    }
  };
  process.on('uncaughtExceptionMonitor', monitor);
  return () => process.off('uncaughtExceptionMonitor', monitor);
}
