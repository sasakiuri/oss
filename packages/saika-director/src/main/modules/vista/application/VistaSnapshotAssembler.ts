// SPDX-License-Identifier: Apache-2.0
import { VISTA_PROTOCOL_VERSION, type VistaIdentity } from '@sasakiuri/saika-protocol/Vista';

import type { ResultBoardSnapshotDto, ResultScope } from '@/shared/ipc/contracts';

import { directorVistaDefinition, vistaDigest, vistaResultScope } from './directorVistaDefinition';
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

function savedSnapshot(row: VistaSourceRow): CanonicalSnapshot | null {
  return row.snapshot_json ? CanonicalSnapshotSchema.parse(JSON.parse(row.snapshot_json)) : null;
}

// Both operands have been parsed into the same fixed schema order. Only the
// top-level sampling time and revision are incidental to this local comparison.
function snapshotContent(snapshot: CanonicalSnapshot): string {
  return JSON.stringify({ ...snapshot, capturedAt: 0, revision: 0 });
}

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
      previous = savedSnapshot(row);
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
    const currentParticipantIds = new Set(participants.map((participant) => participant.id));
    const eventResults = this.history.resultLinks(source);
    const linkedResults = eventResults.filter(
      (link) =>
        link.sourceCompetitionId === source.competition.competitionId && !source.excludedResultIds?.includes(link.id),
    );
    const replacedResults = eventResults.some(
      (link) =>
        currentParticipantIds.has(link.participantId) && link.sourceCompetitionId !== source.competition.competitionId,
    );
    previous ??= savedSnapshot(row);
    // A deleted result cannot revoke corrections already acquired for this
    // finished subject. Partial result acquisition can still add new rows.
    const missingResults =
      previous?.finished &&
      previous.participants.some(
        (participant) =>
          previous.eventRanking?.rows.some((result) => result.id === participant.id) &&
          !linkedResults.some((link) => link.participantId === participant.id),
      );
    const usePublishedResults = Boolean(
      !replacedResults &&
      source.competition.finishedAt &&
      board?.results.some((row) =>
        linkedResults.some((link) => link.id === row.resultId && currentParticipantIds.has(link.participantId)),
      ),
    );
    if (replacedResults || missingResults) {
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
      usePublishedResults
        ? resultProjections.filter((projection) => linkedResults.some((link) => link.id === projection.resultId))
        : [],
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
    if (previous && snapshotContent(previous) === snapshotContent(next)) return { ...previous, capturedAt };
    this.store.saveSnapshot(subjectId, JSON.stringify(next), next.revision);
    return next;
  }

  /** A later run cannot re-certify an earlier run's last coherent published scores. */
  hasPublishedArchive(row: VistaSourceRow): boolean {
    const previous = savedSnapshot(row);
    return !!previous?.finished && previous.eventRanking != null && previous.eventRanking.kind !== 'live';
  }

  private archivedPublishedSnapshot(row: VistaSourceRow, previous: CanonicalSnapshot | null): CanonicalSnapshot | null {
    if (!previous?.finished || !previous.eventRanking || previous.eventRanking.kind === 'live') return null;
    const archived = this.projector.publicScores({
      ...previous,
      capturedAt: this.history.now(),
      participants: previous.participants.map((participant) => ({ ...participant, dataState: 'stale', clock: null })),
      clock: null,
      ranking: previous.ranking ? { ...previous.ranking, state: 'UNVERIFIED' } : null,
      eventRanking: { ...previous.eventRanking, state: 'UNVERIFIED' },
    });
    if (snapshotContent(archived) !== snapshotContent(previous)) {
      archived.revision = row.revision + 1;
      this.store.saveSnapshot(row.id, JSON.stringify(archived), archived.revision);
    }
    return archived;
  }
}
