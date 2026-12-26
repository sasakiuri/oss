// SPDX-License-Identifier: Apache-2.0

/** What to do with the events and the query reply of {@link subscribeThenQuery}. */
export interface SnapshotHandlers<E, R> {
  /** Receives every event while subscribed. */
  readonly onEvent: (event: E) => void;
  /** Receives the query reply while subscribed; `superseded` when an event arrived after the query started. */
  readonly onReply: (reply: R, superseded: boolean) => void;
  /** Receives a query failure while subscribed. */
  readonly onError?: (error: unknown) => void;
}

/**
 * Follows one piece of main-process state: subscribes to its event first, then queries the current value, so no
 * change between the two is missed. Returns the disposer; after it, no event, reply or error is delivered.
 */
export function subscribeThenQuery<E, R>(
  subscribe: (listener: (event: E) => void) => () => void,
  query: () => Promise<R>,
  handlers: SnapshotHandlers<E, R>,
): () => void {
  let active = true;
  let superseded = false;
  const unsubscribe = subscribe((event) => {
    if (!active) return;
    superseded = true;
    handlers.onEvent(event);
  });
  void query().then(
    (reply) => {
      if (active) handlers.onReply(reply, superseded);
    },
    (error: unknown) => {
      if (active) handlers.onError?.(error);
    },
  );
  return () => {
    active = false;
    unsubscribe();
  };
}

/** Applies every event and the reply unless an event was newer: the event wins over an older read. */
export function latestOf<T>(apply: (value: T) => void, onError?: (error: unknown) => void): SnapshotHandlers<T, T> {
  return {
    onEvent: apply,
    onReply: (reply, superseded) => {
      if (!superseded) apply(reply);
    },
    onError,
  };
}
