// SPDX-License-Identifier: Apache-2.0
/** The renderer side of application updates: one React hook for the update panels of Lane, Director and Vista. */
import { useCallback, useEffect, useRef, useState } from 'react';

import type { AppUpdateStateDto } from './state';

/** How a renderer follows the update state and asks for a check or an installation. */
export interface AppUpdateSource {
  /** Calls `listener` with every update state the main process sends, until the returned function is called. */
  readonly onChange: (listener: (state: AppUpdateStateDto) => void) => () => void;
  /** Resolves the current state; a failure rejects with the message to show. */
  readonly getState: () => Promise<AppUpdateStateDto>;
  /** Checks for an update and resolves the state after the check. */
  readonly check: () => Promise<AppUpdateStateDto>;
  /** Installs the downloaded update. */
  readonly install: () => Promise<void>;
}

export interface AppUpdate {
  /** The latest update state, or `null` until the first one arrives. */
  readonly state: AppUpdateStateDto | null;
  /** The failure to show: the last failed read, check or installation, else the error of an `error` state. */
  readonly error: string | null;
  /** A check or installation started here has not finished. */
  readonly busy: boolean;
  readonly check: () => Promise<void>;
  readonly install: () => Promise<void>;
  /** Forgets the last failure, for a panel that is shown again. */
  readonly clearError: () => void;
}

const messageOf = (caught: unknown): string => (caught instanceof Error ? caught.message : String(caught));

/**
 * Follows the update state of `source` while mounted: subscribes first and then reads the current state, which is
 * dropped when a sent state arrived in between. A sent state also outdates a check in flight and replaces the last
 * failure. `source` must keep its identity; a new one subscribes again.
 */
export function useAppUpdate(source: AppUpdateSource): AppUpdate {
  const [state, setState] = useState<AppUpdateStateDto | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [pending, setPending] = useState(0);
  const subscription = useRef(0);
  /** A new request, a sent state or a subscription change supersedes older replies. */
  const revision = useRef(0);

  useEffect(() => {
    setPending(0);
    setFailure(null);
    setState(null);
    let active = true;
    const unsubscribe = source.onChange((next) => {
      if (!active) return;
      revision.current += 1;
      setFailure(null);
      setState(next);
    });
    const requested = revision.current;
    source.getState().then(
      (next) => {
        if (revision.current === requested) setState(next);
      },
      (caught: unknown) => {
        if (revision.current === requested) setFailure(messageOf(caught));
      },
    );
    return () => {
      active = false;
      subscription.current += 1;
      revision.current += 1;
      unsubscribe();
    };
  }, [source]);

  const run = useCallback(async (operation: () => Promise<AppUpdateStateDto | void>) => {
    const owner = subscription.current;
    const requested = ++revision.current;
    setPending((count) => count + 1);
    setFailure(null);
    try {
      const next = await operation();
      if (next && revision.current === requested) setState(next);
    } catch (caught) {
      if (revision.current === requested) setFailure(messageOf(caught));
    } finally {
      if (subscription.current === owner) setPending((count) => count - 1);
    }
  }, []);

  const check = useCallback(() => run(() => source.check()), [run, source]);
  const install = useCallback(() => run(() => source.install()), [run, source]);
  const clearError = useCallback(() => setFailure(null), []);

  return {
    state,
    error: failure ?? (state?.status === 'error' ? state.errorMessage : null),
    busy: pending > 0,
    check,
    install,
    clearError,
  };
}
