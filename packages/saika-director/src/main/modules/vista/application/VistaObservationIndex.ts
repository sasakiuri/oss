// SPDX-License-Identifier: Apache-2.0
import type { SavedSource } from './VistaSourceModel';
import type { SavedSourceRow } from './VistaSourceStore';

/** A transaction-local view of subjects in insertion order, including writes from this observation. */
export class VistaObservationIndex {
  private readonly subjects = new Map<string, SavedSourceRow>();
  private readonly latestByCompetition = new Map<string, SavedSourceRow>();

  constructor(rows: readonly SavedSourceRow[]) {
    for (const { id, source } of rows) this.record(id, source);
  }

  latest(competitionId: string): SavedSourceRow | undefined {
    return this.latestByCompetition.get(competitionId);
  }

  /** Only the competition named by the last reset command needs to check its archived runs. */
  hasReset(competitionId: string, commandId: string): boolean {
    for (const { source } of this.subjects.values()) {
      if (source.competition.competitionId === competitionId && source.resetCommandId === commandId) return true;
    }
    return false;
  }

  record(id: string, source: SavedSource): void {
    const existing = this.subjects.get(id);
    if (existing) {
      // Upserts keep a subject's original position, even when an earlier run is frozen.
      existing.source = source;
      return;
    }
    const row = { id, source };
    this.subjects.set(id, row);
    this.latestByCompetition.set(source.competition.competitionId, row);
  }
}
