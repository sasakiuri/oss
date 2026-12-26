// SPDX-License-Identifier: Apache-2.0
import type { SavedSource } from './VistaSourceModel';

export interface VistaSourceRow {
  id: string;
  source: SavedSource;
  snapshot_json: string | null;
  revision: number;
}

export type SavedSourceRow = Pick<VistaSourceRow, 'id' | 'source'>;

/** The saved Vista subjects and their display snapshots. */
export interface IVistaSourceStore {
  /** Runs the operation in one database transaction. */
  transaction(operation: () => void): void;
  rows(): VistaSourceRow[];
  /** The saved sources in insertion order, without their display snapshots. */
  sources(): SavedSourceRow[];
  row(id: string): VistaSourceRow | null;
  saveSource(id: string, source: SavedSource): void;
  /** Inserts the subject or replaces its saved source, keeping a saved snapshot. */
  upsertSource(id: string, source: SavedSource): void;
  saveSnapshot(id: string, snapshotJson: string, revision: number): void;
}
