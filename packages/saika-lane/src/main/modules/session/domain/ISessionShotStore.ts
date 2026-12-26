// SPDX-License-Identifier: Apache-2.0
import type { Shot } from './Shot';

/**
 * Changes a session's stored shots for a workflow that records its own evidence in the same SQLite transaction,
 * such as a qualification recovery adjudication. Every call runs synchronously inside the caller's transaction.
 */
export interface ISessionShotStore {
  /** Stores a new shot of the session. A stored shot with the same ID is refused. */
  insert(sessionId: string, shot: Shot): void;

  /** Moves a stored shot of the session to another series. False when the session has no such shot. */
  moveToSeries(sessionId: string, shotId: string, seriesNumber: number): boolean;

  /** Whether the session has this stored shot. */
  has(sessionId: string, shotId: string): boolean;
}
