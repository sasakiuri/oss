// SPDX-License-Identifier: MIT
import { VISTA_PROTOCOL_VERSION, type VistaIdentity } from '@sasakiuri/saika-protocol/Vista';

import type { ResultBoardSnapshotDto, ResultScope } from '@/shared/ipc/contracts';

import { directorVistaDefinition, vistaDigest } from './directorVistaDefinition';
import type { VistaSnapshotProjector } from './VistaSnapshotProjector';
import type { VistaSourceHistory } from './VistaSourceHistory';
import {
  CanonicalSnapshotSchema,
  missingResetOperations,
  type CanonicalSnapshot,
  type DirectorVistaResultProjection,
  type SavedSource,
} from './VistaSourceModel';
import type { VistaSourceRecorder } from './VistaSourceRecorder';
import type { IVistaSourceStore, VistaSourceRow } from './VistaSourceStore';

export interface DirectorVistaBoards {
  getSnapshot(eventId: string, scope: ResultScope): Promise<ResultBoardSnapshotDto>;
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
    private readonly projectResults?: (eventId: string, final: boolean) => Promise<DirectorVistaResultProjection[]>,
  ) {}

  /** Retries if any local result, evidence, assignment or publication changed across an async board read. */
  async canonicalSnapshot(subjectId: string): Promise<CanonicalSnapshot> {
    for (let attempt = 0; attempt < 3; attempt++) {
      this.recorder.refreshCompletedTransfers();
      const boundary = this.boundary();
      const source = this.load(subjectId);
      if (!source) throw new Error('Unknown Vista competition');
      if (!source.definition || source.reason) throw new Error(source.reason ?? 'Unsupported competition definition');
      if (
        directorVistaDefinition(source.competition, this.history.registry).fingerprint !== source.definition.fingerprint
      ) {
        throw new Error('The stored competition definition is unavailable; preserve the last display snapshot');
      }
      if (source.frozenShotIds !== null) {
        const archived = this.archivedPublishedSnapshot(subjectId);
        if (archived) return archived;
        if (!source.frozenOperations) throw new Error(missingResetOperations);
      }
      if (source.eventId) {
        const event = this.store.eventType(source.eventId);
        if (!event || event.event_type !== source.competition.competitionTypeId)
          throw new Error('The event binding no longer matches the selected competition');
      }
      const board =
        source.eventId && source.frozenShotIds === null
          ? await this.boards.getSnapshot(
              source.eventId,
              source.competition.roundName === 'Final' || source.competition.competitionTypeId.endsWith('_FINAL')
                ? 'FINAL'
                : 'QUALIFICATION',
            )
          : null;
      const resultProjections =
        board?.results.length && source.eventId && this.projectResults
          ? await this.projectResults(source.eventId, board.resultScope === 'FINAL')
          : [];
      if (boundary !== this.boundary()) continue;
      const { participants, shootOffActive } = this.projector.projectParticipants(source);
      const currentParticipantIds = new Set(participants.map((participant) => participant.id));
      const eventResults = this.history.resultLinks(source);
      const linkedResults = eventResults.filter(
        (link) =>
          link.source_competition_id === source.competition.competitionId &&
          !source.excludedResultIds?.includes(link.id),
      );
      const replacedResults = eventResults.some(
        (link) =>
          currentParticipantIds.has(link.participant_id) &&
          link.source_competition_id !== source.competition.competitionId,
      );
      const row = this.store.row(subjectId)!;
      const previous = row.snapshot_json ? CanonicalSnapshotSchema.parse(JSON.parse(row.snapshot_json)) : null;
      // A deleted result cannot revoke corrections already acquired for this
      // finished subject. Partial result acquisition can still add new rows.
      const missingResults =
        previous?.finished &&
        previous.participants.some(
          (participant) =>
            previous.eventRanking?.rows.some((result) => result.id === participant.id) &&
            !linkedResults.some((link) => link.participant_id === participant.id),
        );
      const usePublishedResults = Boolean(
        !replacedResults &&
        source.competition.finishedAt &&
        board?.results.some((row) =>
          linkedResults.some((link) => link.id === row.resultId && currentParticipantIds.has(link.participant_id)),
        ),
      );
      if (replacedResults || missingResults) {
        const archived = this.archivedPublishedSnapshot(subjectId);
        if (archived) return archived;
      }
      if (usePublishedResults && board)
        this.projector.applyPublishedResults(participants, source, board, linkedResults, resultProjections);
      const capturedAt = this.history.now();
      const competition = source.competition;
      const ranking = this.projector.liveRanking(
        participants,
        source,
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
          eventRanking: board && board.results.length ? this.projector.ranking(board, source) : null,
        }),
      );
      if (previous) {
        const semantic = (value: CanonicalSnapshot) => ({ ...value, capturedAt: 0, revision: 0 });
        if (vistaDigest(semantic(previous)) === vistaDigest(semantic(next))) return { ...previous, capturedAt };
      }
      this.store.saveSnapshot(subjectId, JSON.stringify(next), next.revision);
      return next;
    }
    throw new Error('Source data is changing; waiting for a coherent Vista snapshot');
  }

  /** A later run cannot re-certify an earlier run's last coherent published scores. */
  hasPublishedArchive(row: VistaSourceRow): boolean {
    if (!row.snapshot_json) return false;
    const previous = CanonicalSnapshotSchema.parse(JSON.parse(row.snapshot_json));
    return previous.finished && previous.eventRanking != null && previous.eventRanking.kind !== 'live';
  }

  private archivedPublishedSnapshot(subjectId: string): CanonicalSnapshot | null {
    const row = this.store.row(subjectId)!;
    if (!row.snapshot_json) return null;
    const previous = CanonicalSnapshotSchema.parse(JSON.parse(row.snapshot_json));
    if (!previous.finished || !previous.eventRanking || previous.eventRanking.kind === 'live') return null;
    const archived = this.projector.publicScores({
      ...previous,
      capturedAt: this.history.now(),
      participants: previous.participants.map((participant) => ({ ...participant, dataState: 'stale', clock: null })),
      clock: null,
      ranking: previous.ranking ? { ...previous.ranking, state: 'UNVERIFIED' } : null,
      eventRanking: { ...previous.eventRanking, state: 'UNVERIFIED' },
    });
    if (vistaDigest({ ...archived, capturedAt: 0 }) !== vistaDigest({ ...previous, capturedAt: 0 })) {
      archived.revision = row.revision + 1;
      this.store.saveSnapshot(subjectId, JSON.stringify(archived), archived.revision);
    }
    return archived;
  }

  private boundary(): string {
    return String(this.store.changeCount());
  }

  private load(id: string): SavedSource | null {
    return this.store.row(id)?.source ?? null;
  }
}
