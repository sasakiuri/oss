// SPDX-License-Identifier: Apache-2.0
import { VISTA_PROTOCOL_VERSION, type VistaIdentity } from '@sasakiuri/saika-protocol/Vista';

import type { ResultBoardSnapshotDto, ResultScope } from '@/shared/ipc/contracts';

import { directorVistaDefinition, vistaDigest, vistaResultScope } from './directorVistaDefinition';
import { selectVistaResults } from './VistaResultSelection';
import type { VistaSnapshotProjector } from './VistaSnapshotProjector';
import type { VistaSourceHistory } from './VistaSourceHistory';
import {
  CanonicalSnapshotSchema,
  missingResetOperations,
  type CanonicalSnapshot,
  type DirectorVistaResultProjection,
} from './VistaSourceModel';
import type { VistaSourceRecorder } from './VistaSourceRecorder';
import type { IVistaSourceStore, VistaSourceRow } from './VistaSourceStore';

export interface DirectorVistaBoards {
  read(
    eventId: string,
    scope: ResultScope,
  ): { board: ResultBoardSnapshotDto; display: DirectorVistaResultProjection[] };
}

/**
 * Builds and saves a subject's canonical snapshot from its saved source, the result board and the official
 * result projections, and keeps a finished subject's last published snapshot as its archive.
 */
export class VistaSnapshotAssembler {
  private lastRead: { json: string; canonical?: boolean } | null = null;

  constructor(
    private readonly store: IVistaSourceStore,
    private readonly history: VistaSourceHistory,
    private readonly projector: VistaSnapshotProjector,
    private readonly recorder: VistaSourceRecorder,
    private readonly boards: DirectorVistaBoards,
    private readonly identity: VistaIdentity,
  ) {}

  /** The board and the displayed shots come from one verification of the result list. */
  canonicalSnapshot(subjectId: string): CanonicalSnapshot {
    this.recorder.refreshCompletedTransfers();
    const row = this.store.row(subjectId);
    if (!row) throw new Error('Unknown Vista competition');
    const { source } = row;
    if (!source.definition || source.reason) throw new Error(source.reason ?? 'Unsupported competition definition');
    if (
      directorVistaDefinition(source.competition, this.history.registry).fingerprint !== source.definition.fingerprint
    ) {
      throw new Error('The stored competition definition is unavailable; preserve the last display snapshot');
    }
    let previous: CanonicalSnapshot | null = null;
    if (source.frozenShotIds !== null) {
      previous = this.savedSnapshot(row.snapshot_json);
      const archived = this.archivedPublishedSnapshot(row, previous);
      if (archived) return archived;
      if (!source.frozenOperations) throw new Error(missingResetOperations);
    }
    if (source.eventId && this.history.eventType(source.eventId) !== source.competition.competitionTypeId)
      throw new Error('The event binding no longer matches the selected competition');
    const { board, display: resultProjections } =
      source.eventId && source.frozenShotIds === null
        ? this.boards.read(source.eventId, vistaResultScope(source.competition.competitionTypeId))
        : { board: null, display: [] };
    const inputs = this.projector.readInputs(source);
    const { participants, shootOffActive } = this.projector.projectParticipants(inputs);
    const eventResults = this.history.resultLinks(source);
    previous ??= this.savedSnapshot(row.snapshot_json);
    const { linkedResults, linkedResultIds, preferArchive, usePublishedResults } = selectVistaResults(
      source,
      participants,
      eventResults,
      previous,
      board,
    );
    if (preferArchive) {
      const archived = this.archivedPublishedSnapshot(row, previous);
      if (archived) return archived;
    }
    if (usePublishedResults && board)
      this.projector.applyPublishedResults(participants, inputs, board, linkedResults, resultProjections);
    const capturedAt = this.history.now();
    const competition = source.competition;
    const ranking = this.projector.liveRanking(
      participants,
      inputs,
      usePublishedResults ? resultProjections.filter((projection) => linkedResultIds.has(projection.resultId)) : [],
    );
    if (ranking && usePublishedResults && board?.resultScope === 'FINAL')
      this.projector.applyDeclaredPlacings(ranking, board, linkedResults);
    const next = this.projector.publicScores(
      CanonicalSnapshotSchema.parse({
        protocolVersion: VISTA_PROTOCOL_VERSION,
        sourceId: this.identity.sourceId,
        subjectId,
        generation: vistaDigest({
          competition: subjectId,
          definition: source.definition.fingerprint,
        }),
        revision: row.revision + 1,
        capturedAt,
        label: this.projector.label(source),
        phase: competition.phase,
        finished: competition.phase === 'MATCH_COMPLETE' && competition.finishedAt !== null,
        definition: source.definition,
        participants,
        clock: shootOffActive ? null : this.projector.rangeClock(source, capturedAt),
        ranking,
        eventRanking: board && board.results.length ? this.projector.ranking(board, source, eventResults) : null,
      }),
    );
    return this.saveIfChanged(subjectId, previous, next);
  }

  private savedSnapshot(json: string | null): CanonicalSnapshot | null {
    if (this.lastRead?.json !== json) this.lastRead = null;
    if (!json) return null;
    // Always return a fresh tree. Only identical text that round-trips through the
    // schema can skip validation: older records may need keys reordered or removed.
    const value: unknown = JSON.parse(json);
    if (this.lastRead?.canonical) return value as CanonicalSnapshot;
    const snapshot = CanonicalSnapshotSchema.parse(value);
    // Defer the extra serialization until the same record is read a second time.
    if (this.lastRead) this.lastRead.canonical ??= JSON.stringify(snapshot) === json;
    else this.lastRead = { json };
    return snapshot;
  }

  private saveIfChanged(
    subjectId: string,
    previous: CanonicalSnapshot | null,
    next: CanonicalSnapshot,
  ): CanonicalSnapshot {
    // Both snapshots have the schema's key order. Align only the top-level sample time
    // and revision so the comparison can reuse the exact JSON written on a change.
    const { capturedAt, revision } = next;
    const json = JSON.stringify(next);
    if (previous && JSON.stringify({ ...previous, capturedAt, revision }) === json) return { ...previous, capturedAt };
    this.store.saveSnapshot(subjectId, json, revision);
    this.lastRead = null;
    return next;
  }

  /** A later run cannot re-certify an earlier run's last coherent published scores. */
  hasPublishedArchive(snapshotJson: string | null): boolean {
    const previous = this.savedSnapshot(snapshotJson);
    return !!previous?.finished && previous.eventRanking != null && previous.eventRanking.kind !== 'live';
  }

  private archivedPublishedSnapshot(row: VistaSourceRow, previous: CanonicalSnapshot | null): CanonicalSnapshot | null {
    if (!previous?.finished || !previous.eventRanking || previous.eventRanking.kind === 'live') return null;
    const archived = this.projector.publicScores({
      ...previous,
      revision: row.revision + 1,
      capturedAt: this.history.now(),
      participants: previous.participants.map((participant) => ({ ...participant, dataState: 'stale', clock: null })),
      clock: null,
      ranking: previous.ranking ? { ...previous.ranking, state: 'UNVERIFIED' } : null,
      eventRanking: { ...previous.eventRanking, state: 'UNVERIFIED' },
    });
    return this.saveIfChanged(row.id, previous, archived);
  }
}
