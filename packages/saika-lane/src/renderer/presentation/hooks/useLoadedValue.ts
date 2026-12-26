// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState, type DependencyList } from 'react';

import { subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';

/** A value a view loads from the main process. */
export interface LoadedValue<T> {
  /** The newest loaded or stored value; null until one arrives. A pending or failed load keeps it. */
  readonly value: T | null;
  /** The rejection of the newest load, or null. A load start and `set` clear it. */
  readonly error: unknown;
  /** True from the start of the newest load until it settles; true before the first load. */
  readonly loading: boolean;
  /** Loads again; the reply of an earlier load is dropped. */
  readonly reload: () => void;
  /** Stores a value, such as the answer of a command or an edit, and clears the error. */
  readonly set: (value: T) => void;
}

interface LoadState<T> {
  readonly value: T | null;
  readonly error: unknown;
  readonly loading: boolean;
}

const noEvents = () => () => {};
const ignore = () => {};

/**
 * Loads a value when the view mounts and again whenever `deps` change. Only the newest load stores its reply or
 * failure: a load that a newer one replaced, or that is pending when the view unmounts, is dropped.
 */
export function useLoadedValue<T>(load: () => Promise<T>, deps: DependencyList): LoadedValue<T> {
  const [state, setState] = useState<LoadState<T>>({ value: null, error: null, loading: true });
  const latestLoad = useRef(load);
  latestLoad.current = load;
  const stopLoad = useRef(ignore);

  const reload = useCallback(() => {
    stopLoad.current();
    setState((current) =>
      current.loading && current.error === null ? current : { ...current, error: null, loading: true },
    );
    // A load without events: the disposer drops the reply of a replaced or abandoned load.
    stopLoad.current = subscribeThenQuery(noEvents, () => latestLoad.current(), {
      onEvent: ignore,
      onReply: (value) => setState({ value, error: null, loading: false }),
      onError: (error) => setState((current) => ({ ...current, error, loading: false })),
    });
  }, []);

  useEffect(() => {
    reload();
    return () => stopLoad.current();
    // The caller's deps decide when to load again; `load` is read when a load starts.
  }, deps);

  const set = useCallback((value: T) => setState((current) => ({ ...current, value, error: null })), []);

  return { ...state, reload, set };
}
