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
  const multipleLanes = source.lanes.length > 1;
  const byLane = multipleLanes ? groupBy(observations, (shot) => shot.laneId) : null;
  const transfersFor = orderedLaneRecords(completedTransfers, (transfer) => transfer.sourceLaneId, multipleLanes);
  const shootOffFor = orderedLaneRecords(shootOffShots, (shot) => shot.laneId, multipleLanes);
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

    const extra = shootOffFor(laneId, originLanes).map((shot, index) => ({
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
      transferIds: transfersFor(laneId, originLanes).map((transfer) => transfer.id),
    };
  };
}

/** A single-lane lookup can use the index. Across transfers retain the original interleaving of records. */
function orderedLaneRecords<T>(records: readonly T[], laneOf: (record: T) => string, multipleLanes: boolean) {
  const index = multipleLanes && records.length ? groupBy(records, laneOf) : null;
  return (laneId: string, origins: ReadonlySet<string>): readonly T[] => {
    if (!records.length) return records;
    if (index && origins.size === 1) return index.get(laneId) ?? [];
    return records.filter((record) => origins.has(laneOf(record)));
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

type SeriesCounts = ReadonlyMap<string, readonly { stage: number; series: number; expected: number }[]>;
type RecordedSlots = Map<string, Map<number, number | null>>;

function seriesKey(stage: number, series: number) {
  return `${stage}:${series}`;
}

/** The visible series spans linked sessions. Only the active session supplies the scorecard. */
function indexHistory(shots: Iterable<CompetitionShotObservation>, state: LaneState) {
  const current = seriesKey(state.currentStage.index, state.currentSeries.index);
  const visible = new Map<string, Map<string, number>>();
  const recorded: RecordedSlots = new Map();
  let currentSeriesCount = 0;
  let recordedCount = 0;
  for (const shot of shots) {
    const unscoredSighting = !shot.scored && shot.mode === 'SIGHTING';
    if (!shot.isRecorded && !unscoredSighting) continue;
    const key = seriesKey(shot.stageIndex, shot.seriesIndex);
    if (key === current) currentSeriesCount++;
    const session = shot.sessionId;
    let counts = visible.get(session);
    if (!counts) {
      counts = new Map();
      visible.set(session, counts);
    }
    counts.set(key, (counts.get(key) ?? 0) + 1);

    if (!shot.scored || session !== state.sessionId) continue;
    recordedCount++;
    const slots = recorded.get(key) ?? new Map<number, number | null>();
    const position = shot.shotNumberInSeries;
    // A second observation at the same position makes the slot ambiguous, even for identical scores.
    slots.set(position, slots.has(position) ? null : shot.effectiveScoreX10);
    recorded.set(key, slots);
  }
  return { visible, currentSeriesCount, recorded, recordedCount };
}

function matchesObservedCounts(
  visible: ReadonlyMap<string, ReadonlyMap<string, number>>,
  sessions: ReadonlySet<string>,
  countsBySession: SeriesCounts,
) {
  for (const session of sessions) {
    if (!session) continue;
    const counts = visible.get(session);
    for (const { stage, series, expected } of countsBySession.get(session) ?? []) {
      if ((counts?.get(seriesKey(stage, series)) ?? 0) !== expected) return false;
    }
  }
  return true;
}

function matchesScorecard(recorded: RecordedSlots, score: LaneScore) {
  for (const stage of score.stages)
    for (const series of stage.series) {
      const slots = recorded.get(seriesKey(stage.stageIndex, series.seriesIndex));
      for (const [index, value] of series.shots.entries()) if (slots?.get(index + 1) !== value) return false;
    }
  return true;
}

function matchesHistory(
  shots: Iterable<CompetitionShotObservation>,
  sessions: ReadonlySet<string>,
  countsBySession: SeriesCounts,
  state: LaneState,
  score: LaneScore,
): boolean {
  const { visible, currentSeriesCount, recorded, recordedCount } = indexHistory(shots, state);
  return (
    recordedCount === score.totalShotCount &&
    currentSeriesCount === state.currentSeries.shotsRecorded &&
    matchesObservedCounts(visible, sessions, countsBySession) &&
    matchesScorecard(recorded, score)
  );
}
