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

/** When a request clears the shown error: when it starts (the default), when it succeeds, or never. */
export type ScopedQueryErrorClearing = 'onRequest' | 'onSuccess' | 'never';

/**
 * Polling within a visit: a background request `intervalMs` after the newest request settled. While `paused`, no
 * request starts and a request in flight is dropped; when the pause ends, a background request starts at once.
 */
export interface ScopedQueryPolling {
  readonly intervalMs: number;
  readonly paused?: boolean;
}

export interface ScopedQueryOptions<T> {
  /** Reads the data of the current scope. Throws on failure. Read when a request starts. */
  readonly fetch: () => Promise<T>;
  /**
   * The error the owner shows. A request sets the message of its failure and clears it as `clearsError` says; a hook
   * whose commands report in the same place passes the same setter.
   */
  readonly setError: (message: string | null) => void;
  /** Error text when a request rejects with a value that is not an `Error`. */
  readonly failure?: string;
  /** The error text of a failure. Without it, `errorMessage(caught, failure)`: an error's message or `failure`. */
  readonly describeFailure?: (caught: unknown) => string;
  /**
   * When a request clears the shown error; `'onRequest'` without it. A background request (a poll or
   * `reloadInBackground`) never clears it when it starts, and clears it when it succeeds unless this is `'never'`.
   */
  readonly clearsError?: ScopedQueryErrorClearing;
  /** Polls the data while the visit lasts. */
  readonly poll?: ScopedQueryPolling;
  /**
   * While false, no request starts and the data stays as it is, such as while the view that shows it is closed. A
   * change to true requests the data within the visit. True without it.
   */
  readonly enabled?: boolean;
  /** Combines a successful response with updates received during the read. Must be pure. */
  readonly mergeResponse?: (current: T | null, loaded: T) => T;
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
  /** True from the start of a request until the newest request of the visit settled. */
  readonly loading: boolean;
  /** Requests the data again. Only the newest request of the current visit stores its response. */
  readonly reload: () => Promise<void>;
  /** Requests the data again without setting `loading` or clearing the error first (see `clearsError`). */
  readonly reloadInBackground: () => Promise<void>;
  /** Replaces the data, for a command that answers with it. Ignored once the visit that rendered it ended. */
  readonly set: (data: SetStateAction<T | null>) => void;
  /**
   * Stores data that a command returned or read as the newest response: requests in flight become stale, so an older
   * response cannot replace it, and `loading` ends. Ignored once the visit that rendered it ended.
   */
  readonly setNewest: (data: SetStateAction<T | null>) => void;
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
  const [loading, setLoading] = useState(options.enabled !== false && !options.poll?.paused);
  const latest = useRef(options);
  latest.current = options;
  // Identity distinguishes separate visits to the same scope (A -> B -> A).
  const visit = useMemo(() => {
    const state = {
      active: false,
      requestId: 0,
      pollTimer: undefined as ReturnType<typeof setTimeout> | undefined,
      invalidate: () => {
        state.requestId += 1;
      },
    };
    return state;
  }, [scopeKey]);

  const request = useCallback(
    async (background: boolean) => {
      if (!visit.active) return;
      if (latest.current.enabled === false || latest.current.poll?.paused) {
        setLoading(false);
        return;
      }
      const requestId = ++visit.requestId;
      const isCurrent = () => visit.active && requestId === visit.requestId;
      clearTimeout(visit.pollTimer);
      const { clearsError = 'onRequest' } = latest.current;
      if (!background) {
        setLoading(true);
        if (clearsError === 'onRequest') latest.current.setError(null);
      }
      try {
        const loaded = await latest.current.fetch();
        if (!isCurrent()) return;
        const { mergeResponse } = latest.current;
        if (mergeResponse) setData((current) => mergeResponse(current, loaded));
        else setData(loaded);
        if (clearsError === 'onSuccess' || (background && clearsError === 'onRequest')) latest.current.setError(null);
        latest.current.onData?.(loaded);
      } catch (caught) {
        if (!isCurrent()) return;
        const { describeFailure, failure } = latest.current;
        latest.current.setError(describeFailure ? describeFailure(caught) : errorMessage(caught, failure));
      } finally {
        if (isCurrent()) {
          setLoading(false);
          const { poll } = latest.current;
          if (poll && !poll.paused) visit.pollTimer = setTimeout(() => void request(true), poll.intervalMs);
        }
      }
    },
    [visit],
  );
  const reload = useCallback(() => request(false), [request]);
  const reloadInBackground = useCallback(() => request(true), [request]);

  useEffect(() => {
    visit.active = true;
    setData(null);
    void reload();
    return () => {
      visit.active = false;
      visit.invalidate();
      clearTimeout(visit.pollTimer);
    };
  }, [visit, reload]);

  const enabled = options.enabled ?? true;
  const seenEnabled = useRef({ visit, enabled });
  useEffect(() => {
    const seen = seenEnabled.current;
    seenEnabled.current = { visit, enabled };
    if (seen.visit === visit && !seen.enabled && enabled) void reload();
  }, [visit, enabled, reload]);

  const pollPaused = options.poll?.paused ?? false;
  const seenPause = useRef({ visit, paused: pollPaused });
  useEffect(() => {
    const seen = seenPause.current;
    seenPause.current = { visit, paused: pollPaused };
    // A new visit requests the data anyway; its first response starts the polls unless they are paused.
    if (seen.visit !== visit || seen.paused === pollPaused) return;
    if (pollPaused) {
      clearTimeout(visit.pollTimer);
      visit.invalidate();
      setLoading(false);
    } else {
      void request(true);
    }
  }, [visit, pollPaused, request]);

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

  const setNewest = useCallback(
    (newest: SetStateAction<T | null>) => {
      if (!visit.active) return;
      visit.invalidate();
      setData(newest);
      setLoading(false);
    },
    [visit],
  );

  return { data, loading, reload, reloadInBackground, set, setNewest, visit };
}
