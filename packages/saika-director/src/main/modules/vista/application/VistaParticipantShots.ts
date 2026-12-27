// SPDX-License-Identifier: Apache-2.0
import type { VistaParticipant } from '@sasakiuri/saika-protocol/Vista';

import type { CompetitionShotObservation } from '@/main/modules/mqtt';

import type { Lane, SavedSource, VistaOperations } from './VistaSourceModel';

type LaneState = NonNullable<Lane['competitionState']>;
type LaneScore = NonNullable<Lane['score']>;
type ShotOperations = Pick<VistaOperations, 'completedTransfers' | 'shootOffShots'>;

/** Build the journal and transfer indexes once for all participants in this snapshot. */
export function createParticipantShotReader(
  source: SavedSource,
  observations: readonly CompetitionShotObservation[],
  { completedTransfers, shootOffShots }: ShotOperations,
) {
  const observedFromStart = new Set(source.observedFromStart);
  const byDestination = groupBy(completedTransfers, (transfer) => transfer.destinationLaneId);
  const byLane = source.lanes.length > 1 ? groupBy(observations, (shot) => shot.laneId) : null;
  const countsBySession = groupBy(
    Object.entries(source.observedSeriesCounts ?? {}).map(([key, expected]) => {
      const [session = '', stage, series] = key.split(':');
      return { session, stage: Number(stage), series: Number(series), expected };
    }),
    (count) => count.session,
  );

  return (laneId: string, state: LaneState, score: LaneScore | null) => {
    const originLanes = sourceLanes(laneId, byDestination);
    const sessions = new Set(source.sessionHistory?.[state.sessionId] ?? [state.sessionId]);
    const unique = new Map<string, CompetitionShotObservation>();
    // Across a transfer, keep the original journal order to break equal publication times.
    const deliveries = byLane && originLanes.size === 1 ? (byLane.get(laneId) ?? []) : observations;
    for (const shot of deliveries) {
      if (!originLanes.has(shot.laneId) || !sessions.has(shot.sessionId)) continue;
      const old = unique.get(shot.shotId);
      if (!old || old.publishedAt <= shot.publishedAt) unique.set(shot.shotId, shot);
    }

    const shots = projectObservedShots(unique.values(), source);
    const historyComplete =
      observedFromStart.has(state.sessionId) &&
      score !== null &&
      matchesHistory(unique.values(), sessions, countsBySession, state, score);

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
      shots: [...shots, ...extra],
      historyComplete,
      transferIds: completedTransfers
        .filter((transfer) => originLanes.has(transfer.sourceLaneId))
        .map((transfer) => transfer.id),
    };
  };
}

/** Follow only acknowledged transfers. Set iteration visits each newly discovered Lane once. */
function sourceLanes(laneId: string, byDestination: Map<string, VistaOperations['completedTransfers']>) {
  const lanes = new Set([laneId]);
  for (const destination of lanes) {
    for (const transfer of byDestination.get(destination) ?? []) lanes.add(transfer.sourceLaneId);
  }
  return lanes;
}

function projectObservedShots(
  shots: Iterable<CompetitionShotObservation>,
  source: SavedSource,
): VistaParticipant['shots'] {
  return [...shots]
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
      mode: shot.mode === 'SIGHTING' ? 'sighting' : 'match',
      stage: shot.stageIndex,
      series: shot.seriesIndex,
      recorded: shot.isRecorded,
      corrected: false,
    }));
}

/** Ranking evidence needs all replays of a shot, even when the participant displays only the latest. */
export function indexShotDeliveries(observations: readonly CompetitionShotObservation[]) {
  return groupBy(observations, (shot) => shot.shotId);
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
  state: LaneState,
  score: LaneScore,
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
