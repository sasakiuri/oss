// SPDX-License-Identifier: Apache-2.0
import { classificationSuppressesScore, RESULT_LIST_CLASSIFICATION_CODES } from '@/shared/utils/resultClassification';
import type { VistaParticipant, VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';

import type { ParticipantRecord } from '@/main/modules/championship';
import type { CompetitionShotObservation } from '@/main/modules/mqtt';
import { assembleRankingEvidence, rankWithTies, type EventResultLink } from '@/main/modules/results';
import type { CompetitionTypeRegistry, QualificationRankingInput } from '@/shared/competitionTypes';
import type { ResultBoardSnapshotDto } from '@/shared/ipc/contracts';

import { vistaResultLayout } from './VistaResultLayout';
import { vistaDigest } from './directorVistaDefinition';
import {
  missingResetOperations,
  type CanonicalSnapshot,
  type DirectorVistaResultProjection,
  type Lane,
  type SavedSource,
  type VistaOperations,
} from './VistaSourceModel';

/** The data a projection reads; the source history answers from the shot journal and other modules' records. */
export interface VistaProjectionReaders {
  readonly registry: CompetitionTypeRegistry;
  readonly now: () => number;
  observations(source: SavedSource): CompetitionShotObservation[];
  operations(competitionId: string): VistaOperations;
  participant(id: string): ParticipantRecord | null;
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
    const byId = new Map(participant.shots.filter((shot) => shot.mode === 'match').map((shot) => [shot.id, shot]));
    const byOriginalPosition = new Map<number, VistaParticipant['shots'][number]>();
    const ambiguousPositions = new Set<number>();
    // Unidentified original Final shots can be linked only to the acknowledged finish snapshot.
    if (participant.dataState === 'saved')
      for (const shot of byId.values()) {
        const observation = observations.get(shot.id);
        const slot = observation ? layout.slot(observation.stageIndex, observation.seriesIndex) : null;
        if (shot.recorded && slot && observation && observation.shotNumberInSeries <= slot.shots) {
          const index = slot.shotOffset + observation.shotNumberInSeries - 1;
          if (byOriginalPosition.has(index)) ambiguousPositions.add(index);
          byOriginalPosition.set(index, shot);
        }
      }
    for (const index of ambiguousPositions) byOriginalPosition.delete(index);
    const laneScore = source.lanes.find((lane) => lane.laneId === participant.laneId)?.score;
    const recordedPositions = new Set<number>();
    if (participant.dataState === 'saved' && laneScore)
      for (const stage of laneScore.stages)
        for (const series of stage.series) {
          const slot = layout.slot(stage.stageIndex, series.seriesIndex);
          if (slot) series.shots.forEach((_, index) => recordedPositions.add(slot.shotOffset + index));
        }
    // Stored results may pad positions not fired with zero. Only actual finish slots or an
    // explicit corrected shot establish a shot count; unknown coverage stays unknown.
    const unidentifiedShots = projection.shots.some(
      (shot) => shot.sourceShotId === null && shot.sourceShotIndex === null && !shot.corrected,
    );
    if (unidentifiedShots) participant.historyComplete = false;
    participant.shotCount =
      !unidentifiedShots &&
      participant.dataState === 'saved' &&
      laneScore &&
      recordedPositions.size === laneScore.totalShotCount
        ? projection.shots.filter(
            (shot) =>
              shot.sourceShotId !== null ||
              shot.corrected ||
              (shot.sourceShotIndex !== null && recordedPositions.has(shot.sourceShotIndex)),
          ).length
        : null;
    const projected: VistaParticipant['shots'] = [];
    const used = new Set<string>();
    for (const [index, correction] of projection.shots.entries()) {
      const position = layout.positions[index];
      if (!position) throw new Error('Result shots exceed the selected competition definition');
      const original =
        correction.sourceShotId !== null
          ? byId.get(correction.sourceShotId)
          : correction.sourceShotIndex !== null
            ? byOriginalPosition.get(correction.sourceShotIndex)
            : undefined;
      if (!original && correction.sourceShotId === null && !correction.corrected) continue;
      const id = original?.id ?? correction.sourceShotId ?? `${projection.resultId}:corrected:${index}`;
      if (used.has(id)) throw new Error('A corrected source shot cannot be counted twice');
      used.add(id);
      if (!original) participant.historyComplete = false;
      projected.push({
        id,
        sequence: 0,
        x: original?.x ?? null,
        y: original?.y ?? null,
        score: correction.score,
        mode: 'match',
        ...position,
        recorded: true,
        corrected: correction.corrected || (original !== undefined && original.score !== correction.score),
      });
    }
    // Retain physical observations that the corrected result excludes, without counting them twice.
    const originalIds = new Set([...byOriginalPosition.values()].map((shot) => shot.id));
    const remaining = participant.shots
      .filter((shot) => !used.has(shot.id))
      .map((shot) => {
        if (shot.mode !== 'match' || !shot.recorded) return shot;
        if (originalIds.has(shot.id)) return { ...shot, recorded: false, corrected: true };
        participant.historyComplete = false;
        return shot;
      });
    participant.shots = [
      ...remaining.filter((shot) => shot.mode === 'sighting'),
      ...projected,
      ...remaining.filter((shot) => shot.mode !== 'sighting'),
    ].map((shot, index) => ({ ...shot, sequence: index + 1 }));
  }

  readInputs(source: SavedSource): VistaInputs {
    return { source, observations: this.readers.observations(source), operations: this.operationsOf(source) };
  }

  projectParticipants({ source, observations, operations }: VistaInputs): {
    participants: VistaParticipant[];
    shootOffActive: boolean;
  } {
    const { completedTransfers: completed, decisions, shootOff, shootOffShots } = operations;
    const retired = new Set(completed.map((request) => request.sourceLaneId));
    const joined = new Set(source.competition.laneIds);
    const observedFromStart = new Set(source.observedFromStart);
    const confirmed = new Set(source.confirmedLaneIds);
    const byLane = source.lanes.length > 1 ? groupBy(observations, (shot) => shot.laneId) : null;
    const countsBySession = groupBy(
      Object.entries(source.observedSeriesCounts ?? {}).map(([key, expected]) => {
        const [session = '', stage, series] = key.split(':');
        return { session, stage: Number(stage), series: Number(series), expected };
      }),
      (count) => count.session,
    );
    const participants: VistaParticipant[] = source.lanes
      .filter((lane) => joined.has(lane.laneId) && !retired.has(lane.laneId))
      .map((lane) => {
        const state = lane.competitionState!;
        const score =
          lane.score?.sessionId === state.sessionId && lane.score.acc === source.definition!.scoring
            ? lane.score
            : null;
        const athlete = lane.assignment?.athlete;
        const participant = athlete ? this.readers.participant(athlete.id) : null;
        const originLanes = new Set([lane.laneId]);
        // Only an acknowledged transfer is allowed to establish continuity, including chained moves.
        for (let changed = true; changed;) {
          changed = false;
          for (const transfer of completed)
            if (originLanes.has(transfer.destinationLaneId) && !originLanes.has(transfer.sourceLaneId)) {
              originLanes.add(transfer.sourceLaneId);
              changed = true;
            }
        }
        const sessions = new Set(source.sessionHistory?.[state.sessionId] ?? [state.sessionId]);
        const unique = new Map<string, CompetitionShotObservation>();
        // Across a transfer, keep the original journal order to break equal publication times.
        const deliveries = byLane && originLanes.size === 1 ? (byLane.get(lane.laneId) ?? []) : observations;
        for (const shot of deliveries) {
          if (!originLanes.has(shot.laneId) || !sessions.has(shot.sessionId)) continue;
          const old = unique.get(shot.shotId);
          if (!old || old.publishedAt <= shot.publishedAt) unique.set(shot.shotId, shot);
        }
        const shots = [...unique.values()]
          .sort(
            (a, b) =>
              a.stageIndex - b.stageIndex ||
              a.seriesIndex - b.seriesIndex ||
              a.shotNumberInSeries - b.shotNumberInSeries ||
              a.firedAt.getTime() - b.firedAt.getTime(),
          )
          .map((shot, index) => ({
            id: shot.shotId,
            sequence: index + 1,
            x: shot.targetProfileId === source.definition!.target.profileId ? shot.x : null,
            y: shot.targetProfileId === source.definition!.target.profileId ? shot.y : null,
            score: shot.effectiveScoreX10 / 10,
            mode: shot.mode === 'SIGHTING' ? ('sighting' as const) : ('match' as const),
            stage: shot.stageIndex,
            series: shot.seriesIndex,
            recorded: shot.isRecorded,
            corrected: false,
          }));
        const historyComplete =
          observedFromStart.has(state.sessionId) &&
          score !== null &&
          matchesHistory(unique.values(), sessions, countsBySession, state, score);
        const decision = laneDecision(decisions, lane.laneId);
        const inShootOff = shootOff?.eligibleLaneIds.includes(lane.laneId) === true;
        const finalBoundary =
          state.phase === 'FINISHED' &&
          Boolean(state.finalSnapshotCommandId) &&
          state.finalSnapshotCommandId === score?.finalSnapshotCommandId;
        const dataState: VistaParticipant['dataState'] = source.competition.finishedAt
          ? finalBoundary
            ? 'saved'
            : 'stale'
          : !source.upstreamConnected ||
              !confirmed.has(lane.laneId) ||
              (lane.hardware && lane.hardware.connection.status !== 'connected')
            ? 'stale'
            : 'live';
        const extra = shootOffShots
          .filter((shot) => originLanes.has(shot.laneId))
          .map((shot, index) => ({
            id: `shoot-off:${shot.shotId}`,
            sequence: shots.length + index + 1,
            x: shot.x,
            y: shot.y,
            score: shot.scoreX10 / 10,
            mode: 'shoot-off' as const,
            stage: state.currentStage.index,
            series: shot.iteration - 1,
            recorded: true,
            corrected: false,
          }));
        return {
          id: athlete?.id || `${lane.laneId}:${state.sessionId}`,
          laneId: lane.laneId,
          laneName: lane.laneAlias || (lane.firingPointNumber ? `Lane ${lane.firingPointNumber}` : lane.laneId),
          name: participant?.playerName ?? athlete?.name ?? null,
          affiliation: participant?.affiliation ?? athlete?.teamName ?? null,
          assignmentRevision: vistaDigest({
            laneId: lane.laneId,
            sessionId: state.sessionId,
            assignment: lane.assignment,
            transfers: completed
              .filter((transfer) => originLanes.has(transfer.sourceLaneId))
              .map((transfer) => transfer.id),
          }),
          dataState,
          status:
            participant?.entryStatus && participant.entryStatus !== 'COMPETING'
              ? participant.entryStatus
              : decision
                ? eliminationStatus(decision)
                : inShootOff
                  ? shootOff?.status === 'AWAITING_RESOLUTION'
                    ? 'Shoot-off · awaiting resolution'
                    : 'Shoot-off'
                  : state.phase,
          total: state.currentStage.scored && score ? score.totalScoreX10 / 10 : null,
          shotCount: state.currentStage.scored ? (score?.totalShotCount ?? null) : state.currentSeries.shotsRecorded,
          currentStage: state.currentStage.index,
          currentSeries: inShootOff ? shootOff!.iteration - 1 : state.currentSeries.index,
          mode: inShootOff
            ? 'shoot-off'
            : state.interruption?.status === 'SIGHTING'
              ? 'sighting'
              : state.currentStage.scored
                ? 'match'
                : 'sighting',
          series:
            score?.stages.flatMap((stage) =>
              stage.series.map((series) => ({
                stage: stage.stageIndex,
                index: series.seriesIndex,
                total: series.seriesTotalX10 / 10,
              })),
            ) ?? [],
          shots: [...shots, ...extra],
          historyComplete,
          // The Final ledger does not preserve the acknowledged shoot-off timer origin.
          clock: dataState === 'stale' || inShootOff ? null : this.laneClock(source, lane, this.readers.now()),
        };
      });
    return { participants, shootOffActive: shootOff !== null };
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
    for (const participant of participants) {
      const link = linkedResults.find((result) => result.participantId === participant.id);
      const row = board.results.find((result) => result.resultId === link?.id);
      if (row) {
        participant.total = row.totalScore;
        if (row.classificationCode) participant.status = row.classificationCode;
        else if (row.entryStatus && row.entryStatus !== 'COMPETING') participant.status = row.entryStatus;
        const projection = resultProjections.find(
          (result) => result.resultId === row.resultId && result.participantId === participant.id,
        );
        if (projection) {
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
    }
  }

  /** Orders a finished Final's relay rows by the declared placings. */
  applyDeclaredPlacings(
    ranking: NonNullable<VistaSnapshot['ranking']>,
    board: ResultBoardSnapshotDto,
    linkedResults: readonly EventResultLink[],
  ): void {
    for (const result of ranking.rows) {
      const link = linkedResults.find((candidate) => candidate.participantId === result.id);
      const declared = board.results.find((candidate) => candidate.resultId === link?.id);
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
    const decisions = final ? operations.decisions : [];
    /** The rank of an acknowledged elimination whose status the participant still shows; a published status replaces it. */
    const eliminatedRank = (participant: VistaParticipant) => {
      const decision = laneDecision(decisions, participant.laneId);
      return decision?.commandCompleted && participant.status === eliminationStatus(decision) ? decision.rank : null;
    };
    // Only a tie needs per-shot evidence. Share each input across comparisons within this ranking.
    const inputs = new Map<string, QualificationRankingInput>();
    let byShotId: Map<string, CompetitionShotObservation[]> | undefined;
    const input = (participant: VistaParticipant): QualificationRankingInput => {
      const previous = inputs.get(participant.id);
      if (previous) return previous;
      const projection = projections.find((result) => result.participantId === participant.id);
      const totalScore = participant.total ?? 0;
      const familyName = projection?.familyName ?? participant.name ?? participant.laneName;
      let value: QualificationRankingInput;
      if (projection) {
        value = {
          totalScore,
          familyName,
          seriesScores: projection.seriesScores,
          shots: projection.shots.map((shot) => shot.score),
          rankingShots: projection.rankingShots,
        };
      } else {
        const lane = source.lanes.find((candidate) => candidate.laneId === participant.laneId);
        const series =
          lane?.score?.stages
            .flatMap((stage) =>
              stage.series.map((entry) => ({
                stageIndex: stage.stageIndex,
                seriesIndex: entry.seriesIndex,
                scoresX10: entry.shots,
              })),
            )
            .sort((a, b) => a.stageIndex - b.stageIndex || a.seriesIndex - b.seriesIndex) ?? [];
        // Keep every delivery of a selected shot in journal order, including replays on another Lane.
        byShotId ??= groupBy(observations, (shot) => shot.shotId);
        const deliveries: CompetitionShotObservation[] = [];
        for (const shot of participant.shots) {
          if (shot.mode === 'match' && shot.recorded) {
            for (const delivery of byShotId.get(shot.id) ?? []) deliveries.push(delivery);
          }
        }
        value = {
          totalScore,
          familyName,
          seriesScores: participant.series.map((series) => series.total ?? 0),
          shots: series.flatMap((entry) => entry.scoresX10.map((score) => score / 10)),
          rankingShots: assembleRankingEvidence(series, deliveries),
        };
      }
      inputs.set(participant.id, value);
      return value;
    };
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
    if (
      !source.competition.finishedAt &&
      source.competition.laneIds.some(
        (laneId) =>
          !source.competition.transferredSourceLaneIds?.includes(laneId) && !source.confirmedLaneIds?.includes(laneId),
      )
    )
      return null;
    if (source.lanes.some((lane) => lane.competitionState?.interruption || lane.safetyState?.status === 'STOPPED'))
      return null;
    return this.competitionClock(source, sampledAt);
  }

  private competitionClock(source: SavedSource, sampledAt: number): VistaSnapshot['clock'] {
    const competition = source.competition;
    const timer = competition.activeTimer;
    if ((!source.upstreamConnected && !competition.finishedAt) || !timer) return null;
    const startsAt = Date.parse(timer.timerStartAt);
    const scheduled = !competition.finishedAt && sampledAt < startsAt;
    sampledAt = scheduled
      ? Date.parse(competition.publishedAt)
      : Math.max(Date.parse(competition.publishedAt), startsAt);
    return {
      generation: `${competition.competitionId}:${timer.timerStartAt}:${timer.stageIndex}:${timer.seriesIndex}`,
      revision: Math.max(0, sampledAt),
      label: scheduled ? 'Scheduled' : timer.timerScope === 'STAGE' ? 'Stage' : 'Series',
      state: competition.finishedAt || scheduled ? 'stopped' : 'running',
      remainingMs: scheduled
        ? timer.timerDurationSeconds * 1000
        : Math.max(
            0,
            startsAt +
              timer.timerDurationSeconds * 1000 -
              (competition.finishedAt ? Date.parse(competition.finishedAt) : sampledAt),
          ),
      sampledAt,
    };
  }

  private laneClock(source: SavedSource, lane: Lane, sampledAt: number): VistaParticipant['clock'] {
    const state = lane.competitionState!;
    const now = sampledAt;
    sampledAt = Date.parse(state.publishedAt);
    const interruption = state.interruption;
    const safety = lane.safetyState;
    const finished = Boolean(source.competition.finishedAt) || state.phase === 'FINISHED';
    if (safety?.status === 'STOPPED' && safety.timerSnapshot?.competitionId === source.competition.competitionId)
      return {
        generation: `${state.sessionId}:${safety.safetyStopId}`,
        revision: Math.max(0, Date.parse(safety.publishedAt)),
        label: 'Stopped',
        state: 'stopped',
        remainingMs: safety.timerSnapshot.remainingSeconds * 1000,
        sampledAt,
      };
    if (safety?.status === 'STOPPED') return null;
    if (interruption) {
      const running = ['RUNNING_MATCH', 'SIGHTING'].includes(interruption.status) && interruption.resumeAt !== null;
      // Finish does not capture the interruption timer's actual stopped sample.
      if (finished && running) return null;
      const startsAt = interruption.resumeAt === null ? null : Date.parse(interruption.resumeAt);
      const scheduled = running && now < startsAt!;
      if (running && !scheduled) sampledAt = Math.max(sampledAt, startsAt!);
      return {
        generation: `${state.sessionId}:${interruption.interruptionId}`,
        revision: Math.max(0, sampledAt),
        label: scheduled ? 'Scheduled' : interruption.status,
        state: running && !scheduled ? 'running' : 'stopped',
        remainingMs: running
          ? Math.max(
              0,
              (interruption.authorizedRemainingSeconds ?? interruption.capturedRemainingSeconds) * 1000 -
                (scheduled ? 0 : sampledAt - startsAt!),
            )
          : interruption.capturedRemainingSeconds * 1000,
        sampledAt,
      };
    }
    const clock = this.competitionClock(source, this.readers.now());
    return finished && clock?.state === 'running' ? null : clock;
  }

  label(source: SavedSource): string {
    return `${source.eventName ?? source.competition.competitionTypeName} · ${source.competition.roundName}${source.relay ? ` · Relay ${source.relay}` : ''} · ${source.competition.competitionId.slice(0, 8)}${source.resetCommandId ? ` · Reset ${source.resetCommandId.slice(0, 8)}` : ''}`;
  }
}

function groupBy<T>(values: Iterable<T>, keyOf: (value: T) => string): Map<string, T[]> {
  const groups = new Map<string, T[]>();
  for (const value of values) {
    const key = keyOf(value);
    const group = groups.get(key);
    if (group) group.push(value);
    else groups.set(key, [value]);
  }
  return groups;
}

/** Compare each recorded score slot once. An ambiguous slot cannot confirm a score. */
function matchesHistory(
  shots: Iterable<CompetitionShotObservation>,
  sessions: Set<string>,
  countsBySession: Map<string, { stage: number; series: number; expected: number }[]>,
  state: NonNullable<Lane['competitionState']>,
  score: NonNullable<Lane['score']>,
): boolean {
  const visible: CompetitionShotObservation[] = [];
  const recorded = new Map<string, Map<number, number | null>>();
  let recordedCount = 0;
  for (const shot of shots) {
    if (shot.isRecorded || (!shot.scored && shot.mode === 'SIGHTING')) visible.push(shot);
    if (shot.scored && shot.isRecorded && shot.sessionId === state.sessionId) {
      recordedCount++;
      const key = `${shot.stageIndex}:${shot.seriesIndex}`;
      const slots = recorded.get(key) ?? new Map<number, number | null>();
      const position = shot.shotNumberInSeries;
      slots.set(position, slots.has(position) ? null : shot.effectiveScoreX10);
      recorded.set(key, slots);
    }
  }
  const bySeries = groupBy(visible, (shot) => `${shot.stageIndex}:${shot.seriesIndex}`);
  const current = bySeries.get(`${state.currentStage.index}:${state.currentSeries.index}`);
  if (recordedCount !== score.totalShotCount || (current?.length ?? 0) !== state.currentSeries.shotsRecorded)
    return false;
  for (const session of sessions) {
    if (!session) continue;
    for (const { stage, series, expected } of countsBySession.get(session) ?? []) {
      const group = bySeries.get(`${stage}:${series}`) ?? [];
      if (group.filter((shot) => shot.sessionId === session).length !== expected) return false;
    }
  }
  for (const stage of score.stages)
    for (const series of stage.series) {
      const slots = recorded.get(`${stage.stageIndex}:${series.seriesIndex}`);
      for (const [index, value] of series.shots.entries()) if (slots?.get(index + 1) !== value) return false;
    }
  return true;
}

/** The latest Final checkpoint decision that selected the Lane. */
function laneDecision(decisions: VistaOperations['decisions'], laneId: string) {
  return [...decisions].reverse().find((candidate) => candidate.selectedLaneId === laneId);
}

/** The participant status a Final checkpoint decision shows. */
function eliminationStatus(decision: VistaOperations['decisions'][number]): string {
  return `${decision.commandCompleted ? 'Eliminated' : 'Elimination pending'} · rank ${decision.rank} · after shot ${decision.afterShot}`;
}
