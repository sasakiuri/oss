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
  transaction<T>(operation: () => T): T;
  /** The saved sources in insertion order, without their display snapshots. */
  sources(): SavedSourceRow[];
  /** The requested sources' snapshots, including null for a source with no saved snapshot. */
  snapshotJson(ids: readonly string[]): Map<string, string | null>;
  row(id: string): VistaSourceRow | null;
  saveSource(id: string, source: SavedSource): void;
  /** Keeps the saved snapshot. Returns false when the supplied previous source matches and no write was needed. */
  upsertSource(id: string, source: SavedSource, previous?: SavedSource | null): boolean;
  saveSnapshot(id: string, snapshotJson: string, revision: number): void;
}
