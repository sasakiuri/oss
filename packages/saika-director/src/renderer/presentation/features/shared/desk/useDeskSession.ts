// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react';

import { useOperatorChange } from '@/renderer/presentation/hooks/useOperatorChange';

/** Calls `onExpire` when a desk connection's `expiresAt` passes. Nothing is scheduled while `expiresAt` is absent. */
export function useDeskExpiry(expiresAt: string | null | undefined, onExpire: () => void): void {
  const latest = useRef(onExpire);
  latest.current = onExpire;
  useEffect(() => {
    if (!expiresAt) return;
    const timer = window.setTimeout(() => latest.current(), Math.max(0, Date.parse(expiresAt) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [expiresAt]);
}

/** What differs between the Node desks. The options are read when they are used. */
export interface DeskSessionOptions {
  /** The error shown when the desk connection expires. */
  readonly expiredMessage: string;
  /** The error shown when the current action fails. */
  readonly failureMessage: (caught: unknown) => string;
  /** Forgets what the desk read or prepared with the connection. Runs whenever the connection ends. */
  readonly onEnd: () => void;
  /**
   * What a failed action leaves: `'end'` ends the connection as on expiry, so nothing unconfirmed stays on screen; a
   * function forgets what the failure made uncertain and keeps the connection. An action run with `keepOnFailure`
   * only shows the error.
   */
  readonly onFailure: 'end' | (() => void);
  /** Ends the connection when the window is hidden. */
  readonly endWhenHidden?: boolean;
}

export interface DeskSessionState<TSession> {
  /** The open connection, or null while disconnected. */
  readonly session: TSession | null;
  /** Stores the connection an action opened. */
  readonly setSession: (session: TSession) => void;
  readonly busy: boolean;
  readonly error: string | null;
  readonly setError: (error: string | null) => void;
  /** Ends the connection: forgets it and what was read with it, shows `message` and ignores requests in flight. */
  readonly end: (message?: string | null) => void;
  /**
   * Runs one desk action and makes earlier actions stale: `current()` tells the action whether it may still change
   * what the desk shows. A failure of the current action is handled as `onFailure` says.
   */
  readonly run: (
    action: (current: () => boolean) => Promise<void>,
    options?: { readonly keepOnFailure?: boolean },
  ) => Promise<void>;
}

/**
 * Owns one Node desk connection opened for the window's operator. The connection ends when it expires, when the
 * operator changes, when the owner unmounts and, with `endWhenHidden`, when the window is hidden. A response that
 * arrives after the connection ended or after a newer action started is ignored.
 */
export function useDeskSession<TSession extends { readonly expiresAt: string }>(
  options: DeskSessionOptions,
): DeskSessionState<TSession> {
  const [session, setSession] = useState<TSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const generation = useRef(0);
  const latest = useRef(options);
  latest.current = options;

  const end = useCallback((message: string | null = null) => {
    generation.current++;
    setSession(null);
    setBusy(false);
    setError(message);
    latest.current.onEnd();
  }, []);

  useEffect(
    () => () => {
      generation.current++;
    },
    [],
  );
  const endWhenHidden = options.endWhenHidden;
  useEffect(() => {
    if (!endWhenHidden) return;
    const hide = () => {
      if (document.hidden) end();
    };
    document.addEventListener('visibilitychange', hide);
    return () => document.removeEventListener('visibilitychange', hide);
  }, [endWhenHidden, end]);
  // What the desk shows belongs to the operator who connected; another operator connects again.
  useOperatorChange(() => end());
  useDeskExpiry(session?.expiresAt, () => end(latest.current.expiredMessage));

  const run = useCallback(
    async (action: (current: () => boolean) => Promise<void>, { keepOnFailure = false } = {}) => {
      const sequence = ++generation.current;
      const current = () => sequence === generation.current;
      setBusy(true);
      setError(null);
      try {
        await action(current);
      } catch (caught) {
        if (current()) {
          const { failureMessage, onFailure } = latest.current;
          const message = failureMessage(caught);
          if (keepOnFailure) {
            setError(message);
          } else if (onFailure === 'end') {
            end(message);
          } else {
            setError(message);
            onFailure();
          }
        }
      } finally {
        if (current()) setBusy(false);
      }
    },
    [end],
  );

  return { session, setSession, busy, error, setError, end, run };
}
