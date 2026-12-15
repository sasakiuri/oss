// SPDX-License-Identifier: MIT
import type { SavedSource } from './VistaSourceModel';

export interface VistaSourceRow {
  id: string;
  source: SavedSource;
  snapshot_json: string | null;
  revision: number;
}

export type SavedSourceRow = Pick<VistaSourceRow, 'id' | 'source'>;

export interface VistaParticipantRecord {
  id: string;
  event_id: string;
  player_name: string;
  affiliation: string;
  entry_status: string;
}

/** Saved Vista subjects and the Director records a Vista snapshot reads. */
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
  participant(id: string): VistaParticipantRecord | null;
  eventLabels(eventId: string): { name: string; championship: string } | undefined;
  eventType(eventId: string): { event_type: string } | undefined;
}
