// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef } from 'react';

/**
 * Loads state on mount and coalesces polls and change notifications during a read into one follow-up.
 * A slow bridge must still deliver results when the read takes longer than the polling interval.
 * An explicit refresh after a command supersedes any older read. Nothing is delivered after unmount.
 * The arguments are read once, when the component mounts.
 */
export function useBridgeRefresh<T>(
  load: () => Promise<T>,
  intervalMs: number,
  onLoad: (value: T) => void,
  /** Receives a failed load; `latest` is false once a newer request has started. */
  onError: (cause: unknown, latest: boolean) => void,
): () => Promise<void> {
  const current = useRef<() => Promise<void>>(async () => undefined);
  useEffect(() => {
    let active = true;
    let serial = 0;
    let loading = false;
    let queued = false;
    const refresh = async () => {
      if (!active) return;
      const request = ++serial;
      loading = true;
      queued = false;
      try {
        const next = await load();
        if (active && request === serial) onLoad(next);
      } catch (cause) {
        if (active) onError(cause, request === serial);
      } finally {
        if (active && request === serial) {
          loading = false;
          if (queued) void refresh();
        }
      }
    };
    current.current = refresh;
    const schedule = () => {
      if (loading) queued = true;
      else void refresh();
    };
    const off = window.vista.onChange(schedule);
    schedule();
    const poll = window.setInterval(schedule, intervalMs);
    return () => {
      active = false;
      off();
      clearInterval(poll);
    };
  }, []);
  return () => current.current();
}
