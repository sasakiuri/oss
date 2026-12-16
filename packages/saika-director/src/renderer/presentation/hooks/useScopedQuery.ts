import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction } from 'react';

import { errorMessage } from '@/renderer/services/serviceError';

/**
 * One visit of a scope. A new visit starts when the scope key changes (also on a return to an earlier scope,
 * A -> B -> A) and ends when the scope changes again or the owner unmounts.
 */
export interface ScopeVisit {
  /** True while the visit lasts; requests and commands check it before they change state. */
  readonly active: boolean;
  /** Makes the visit's pending requests stale, so that only a later request stores its response. */
  readonly invalidate: () => void;
}

export interface ScopedQueryOptions<T> {
  /** Reads the data of the current scope. Throws on failure. Read when a request starts. */
  readonly fetch: () => Promise<T>;
  /**
   * The error the owner shows. A request clears it when it starts and sets the message of its failure; a hook whose
   * commands report in the same place passes the same setter.
   */
  readonly setError: (message: string | null) => void;
  /** Error text when a request rejects with a value that is not an `Error`. */
  readonly failure?: string;
  /** Runs with the response of the newest request, in the update that stores it. */
  readonly onData?: (data: T) => void;
  /**
   * Another view's signal that the data changed, such as a counter. A new value requests the data again within the
   * current visit and keeps the data, forms and selection meanwhile. A value that changes with the scope adds no
   * request to the new visit's own.
   */
  readonly refreshSignal?: unknown;
}

export interface ScopedQuery<T> {
  /** The newest response of this visit, or null before the first one. */
  readonly data: T | null;
  readonly loading: boolean;
  /** Requests the data again. Only the newest request of the current visit stores its response. */
  readonly reload: () => Promise<void>;
  /** Replaces the data, for a command that answers with it. Ignored once the visit that rendered it ended. */
  readonly set: (data: SetStateAction<T | null>) => void;
  readonly visit: ScopeVisit;
}

/**
 * Owns the data of one scope and discards stale responses: a response of an earlier visit, of an unmounted owner,
 * or of a request that a newer one replaced is ignored. `scopeKey` must change whenever `fetch` reads another
 * scope. The data is cleared when a visit starts. A visit is reactivated only by the development-only Strict Mode
 * remount.
 */
export function useScopedQuery<T>(scopeKey: string, options: ScopedQueryOptions<T>): ScopedQuery<T> {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(options);
  latest.current = options;
  // Identity distinguishes separate visits to the same scope (A -> B -> A).
  const visit = useMemo(() => {
    const state = {
      active: false,
      requestId: 0,
      invalidate: () => {
        state.requestId += 1;
      },
    };
    return state;
  }, [scopeKey]);

  const reload = useCallback(async () => {
    if (!visit.active) return;
    const requestId = ++visit.requestId;
    const isCurrent = () => visit.active && requestId === visit.requestId;
    setLoading(true);
    latest.current.setError(null);
    try {
      const loaded = await latest.current.fetch();
      if (!isCurrent()) return;
      setData(loaded);
      latest.current.onData?.(loaded);
    } catch (caught) {
      if (isCurrent()) latest.current.setError(errorMessage(caught, latest.current.failure));
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [visit]);

  useEffect(() => {
    visit.active = true;
    setData(null);
    void reload();
    return () => {
      visit.active = false;
      visit.invalidate();
    };
  }, [visit, reload]);

  const refreshSignal = options.refreshSignal;
  const seenSignal = useRef({ visit, signal: refreshSignal });
  useEffect(() => {
    const seen = seenSignal.current;
    seenSignal.current = { visit, signal: refreshSignal };
    // A new visit requests the data anyway, also when the signal changed with the scope.
    if (seen.visit !== visit || Object.is(seen.signal, refreshSignal)) return;
    void reload();
  }, [visit, refreshSignal, reload]);

  const set = useCallback(
    (update: SetStateAction<T | null>) => {
      if (visit.active) setData(update);
    },
    [visit],
  );

  return { data, loading, reload, set, visit };
}
