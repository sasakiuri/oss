// SPDX-License-Identifier: Apache-2.0
import { classificationSuppressesScore, RESULT_LIST_CLASSIFICATION_CODES } from '@/shared/utils/resultClassification';
import type { VistaParticipant, VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';

import type { CompetitionShotObservation } from '@/main/modules/mqtt';
import { rankWithTies, type EventResultLink } from '@/main/modules/results';
import type { CompetitionTypeRegistry } from '@/shared/competitionTypes';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';

import { projectRangeClock } from './VistaClocks';
import { eliminationStatus, projectVistaParticipants, type ParticipantReaders } from './VistaParticipants';
import { createRankingInputReader } from './VistaRankingInput';
import { indexLatestDecisions, indexPublishedRows } from './VistaResultIndex';
import { vistaResultLayout } from './VistaResultLayout';
import { reconcileResultShots } from './VistaResultShots';
import { vistaDigest } from './directorVistaDefinition';
import {
  missingResetOperations,
  type CanonicalSnapshot,
  type DirectorVistaResultProjection,
  type SavedSource,
  type VistaOperations,
} from './VistaSourceModel';

/** The data a projection reads; the source history answers from the shot journal and other modules' records. */
export interface VistaProjectionReaders extends ParticipantReaders {
  readonly registry: CompetitionTypeRegistry;
  observations(source: SavedSource): CompetitionShotObservation[];
  operations(competitionId: string): VistaOperations;
}
interface VistaInputs {
  source: SavedSource;
  observations: CompetitionShotObservation[];
  operations: VistaOperations;
}

/** Projects a saved competition source into Vista participants, rankings and clocks. */
export class VistaSnapshotProjector {
  constructor(private readonly readers: VistaProjectionReaders) {}

  publicScores(snapshot: CanonicalSnapshot): CanonicalSnapshot {
    const publicRanking = (ranking: VistaSnapshot['ranking']) => {
      if (!ranking) return null;
      const rows = ranking.rows.map((row) =>
        classificationSuppressesScore(row.classification) ? { ...row, total: null } : row,
      );
      if (rows.every((row, index) => row.total === ranking.rows[index]!.total)) return ranking;
      const next = { ...ranking, rows, revision: '' };
      return { ...next, revision: vistaDigest(next) };
    };
    return {
      ...snapshot,
      participants: snapshot.participants.map((participant) =>
        classificationSuppressesScore(participant.status)
          ? { ...participant, total: null, series: participant.series.map((series) => ({ ...series, total: null })) }
          : participant,
      ),
      ranking: publicRanking(snapshot.ranking),
      eventRanking: publicRanking(snapshot.eventRanking),
    };
  }

  applyResultShots(
    participant: VistaParticipant,
    projection: DirectorVistaResultProjection,
    source: SavedSource,
    observations: Map<string, CompetitionShotObservation>,
    layout = vistaResultLayout(source),
  ): void {
    reconcileResultShots(participant, projection, layout.scoreForLane(participant.laneId), observations, layout);
  }

  readInputs(source: SavedSource): VistaInputs {
    return { source, observations: this.readers.observations(source), operations: this.operationsOf(source) };
  }

  projectParticipants({ source, observations, operations }: VistaInputs): {
    participants: VistaParticipant[];
    shootOffActive: boolean;
  } {
    return {
      participants: projectVistaParticipants(source, observations, operations, this.readers),
      shootOffActive: operations.shootOff !== null,
    };
  }

  ranking(
    board: ResultBoardSnapshotDto,
    source: SavedSource,
    links: readonly EventResultLink[],
  ): VistaSnapshot['ranking'] {
    const participants = new Map(links.map((link) => [link.id, link.participantId]));
    return {
      scope: `${source.eventName ?? source.eventId} · ${board.resultScope} · all relays`,
      kind: board.referenceOnly ? 'reference' : 'competition',
      revision: board.snapshotRevision,
      state: board.state === 'DEADLINE_REVIEW' ? 'REVIEW_REQUIRED' : board.state,
      rows: board.results.map((row) => ({
        id: participants.get(row.resultId) ?? row.resultId,
        rank: row.rank > 0 ? row.rank : null,
        name: row.playerName,
        affiliation: row.affiliation,
        total: classificationSuppressesScore(row.classificationCode ?? row.entryStatus) ? null : row.totalScore,
        classification: row.classificationCode ?? (row.entryStatus === 'COMPETING' ? null : row.entryStatus),
      })),
    };
  }

  /** Shows the published totals, classifications and official shots of the results this subject filed. */
  applyPublishedResults(
    participants: VistaParticipant[],
    { source, observations: shots }: VistaInputs,
    board: ResultBoardSnapshotDto,
    linkedResults: readonly EventResultLink[],
    resultProjections: readonly DirectorVistaResultProjection[],
  ): void {
    let layout: ReturnType<typeof vistaResultLayout> | undefined;
    const observations = new Map(shots.map((shot) => [shot.shotId, shot]));
    const published = indexPublishedRows(board, linkedResults, resultProjections);
    for (const participant of participants) {
      const match = published.get(participant.id);
      if (!match) continue;
      const { row, projection } = match;
      participant.total = row.totalScore;
      if (row.classificationCode) participant.status = row.classificationCode;
      else if (row.entryStatus && row.entryStatus !== 'COMPETING') participant.status = row.entryStatus;
      if (!projection) continue;
      if (!row.classificationCode && ['eliminated', 'finished'].includes(projection.status))
        participant.status = projection.status;
      layout ??= vistaResultLayout(source);
      this.applyResultShots(participant, projection, source, observations, layout);
      participant.series = layout.series.flatMap(({ stage, index }, seriesOffset) => {
        const total = projection.seriesScores[seriesOffset];
        return total === undefined ? [] : [{ stage, index, total }];
      });
    }
  }

  /** Orders a finished Final's relay rows by the declared placings. */
  applyDeclaredPlacings(
    ranking: NonNullable<VistaSnapshot['ranking']>,
    board: ResultBoardSnapshotDto,
    linkedResults: readonly EventResultLink[],
  ): void {
    const published = indexPublishedRows(board, linkedResults);
    for (const result of ranking.rows) {
      const declared = published.get(result.id)?.row;
      if (declared) result.rank = declared.rank > 0 ? declared.rank : null;
    }
    ranking.rows.sort((a, b) => (a.rank ?? Number.MAX_SAFE_INTEGER) - (b.rank ?? Number.MAX_SAFE_INTEGER));
    ranking.revision = vistaDigest({ ...ranking, revision: '' });
  }

  /** Director owns the comparison and its live scope; no persisted official ranking is changed. */
  liveRanking(
    participants: VistaParticipant[],
    { source, observations, operations }: VistaInputs,
    projections: DirectorVistaResultProjection[] = [],
  ): VistaSnapshot['ranking'] {
    const definition = this.readers.registry.get(source.competition.competitionTypeId);
    const strategy = this.readers.registry.getStrategyFor(definition);
    const final = definition.config.name === 'Final';
    const decisions = final ? indexLatestDecisions(operations.decisions) : null;
    /** The rank of an acknowledged elimination whose status the participant still shows; a published status replaces it. */
    const eliminatedRank = (participant: VistaParticipant) => {
      const decision = decisions?.get(participant.laneId);
      return decision?.commandCompleted && participant.status === eliminationStatus(decision) ? decision.rank : null;
    };
    const input = createRankingInputReader(source, observations, projections);
    const classified = (participant: VistaParticipant) =>
      (RESULT_LIST_CLASSIFICATION_CODES as readonly string[]).includes(participant.status);
    const rankable = (participant: VistaParticipant) => participant.total !== null && !classified(participant);
    // Missing higher-priority evidence makes the whole tied total provisional.
    const ranked = rankWithTies(participants.filter(rankable), {
      score: (participant) => participant.total!,
      compare: (a, b) => strategy.compareResults(input(a), input(b), definition.resultFormat),
      displayOrder: (a, b) => strategy.compareEqualResultsForDisplay?.(input(a), input(b)) ?? 0,
      comparisonIssues: (a, b) => strategy.assessComparison?.(input(a), input(b), definition.resultFormat).issues ?? [],
    });
    const ordered = ranked.map(({ item }) => item);
    const ranks = new Map(ranked.map(({ item, rank, issues }) => [item.id, issues.length ? null : rank]));
    ordered.push(...participants.filter((participant) => !rankable(participant)));
    const ranking: NonNullable<VistaSnapshot['ranking']> = {
      scope: `${this.label(source)} · current competition only`,
      kind: 'live',
      revision: '',
      state: 'DRAFT',
      rows: ordered.map((participant) => {
        return {
          id: participant.id,
          // Final eliminations are an official operation, never inferred from a live total.
          rank: !rankable(participant)
            ? null
            : final
              ? eliminatedRank(participant)
              : (ranks.get(participant.id) ?? null),
          name: participant.name ?? participant.laneName,
          affiliation: participant.affiliation,
          total: classificationSuppressesScore(participant.status) ? null : participant.total,
          classification: classified(participant) ? participant.status : null,
        };
      }),
    };
    ranking.revision = vistaDigest(ranking);
    return ranking;
  }

  /** The source's Final and transfer operations: current ones while live, the frozen ones of a reset archive. */
  private operationsOf(source: SavedSource): VistaOperations {
    const operations =
      source.frozenShotIds === null
        ? this.readers.operations(source.competition.competitionId)
        : source.frozenOperations;
    if (!operations) throw new Error(missingResetOperations);
    return operations;
  }

  rangeClock(source: SavedSource, sampledAt: number): VistaSnapshot['clock'] {
    return projectRangeClock(source, sampledAt);
  }

  label(source: SavedSource): string {
    return `${source.eventName ?? source.competition.competitionTypeName} · ${source.competition.roundName}${source.relay ? ` · Relay ${source.relay}` : ''} · ${source.competition.competitionId.slice(0, 8)}${source.resetCommandId ? ` · Reset ${source.resetCommandId.slice(0, 8)}` : ''}`;
  }
}
