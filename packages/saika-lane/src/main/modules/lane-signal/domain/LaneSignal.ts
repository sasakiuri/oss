// SPDX-License-Identifier: Apache-2.0

/** The part of a Lane-owned signal state that the signal service relies on. */
export interface LaneSignalState<Self> {
  readonly status: 'ACTIVE' | 'CLEARED';
  /** The cleared copy of an active signal. */
  clear(clearedBy: string): Self;
}

/** Append-only event store of one Lane-owned signal; the latest event is the current state. */
export interface ILaneSignalRepository<State> {
  getCurrent(): State | null;
  appendActive(state: State): void;
  appendCleared(state: State): void;
}
