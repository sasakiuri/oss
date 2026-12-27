// SPDX-License-Identifier: Apache-2.0
import type { VistaParticipant } from '@sasakiuri/saika-protocol/Vista';

import type { CompetitionShotObservation } from '@/main/modules/mqtt';

import type { vistaResultLayout } from './VistaResultLayout';
import type { DirectorVistaResultProjection, Lane } from './VistaSourceModel';

type Shot = VistaParticipant['shots'][number];
type Layout = ReturnType<typeof vistaResultLayout>;

/** Resolve a shot by position only when the saved finish and exactly one observation identify it. */
function originalPositions(
  shots: Iterable<Shot>,
  observations: ReadonlyMap<string, CompetitionShotObservation>,
  layout: Layout,
): Map<number, Shot> {
  const positions = new Map<number, Shot>();
  const ambiguous = new Set<number>();
  for (const shot of shots) {
    const observation = observations.get(shot.id);
    if (!shot.recorded || !observation) continue;
    const slot = layout.slot(observation.stageIndex, observation.seriesIndex);
    if (slot && observation.shotNumberInSeries <= slot.shots) {
      const index = slot.shotOffset + observation.shotNumberInSeries - 1;
      if (positions.has(index)) ambiguous.add(index);
      positions.set(index, shot);
    }
  }
  for (const index of ambiguous) positions.delete(index);
  return positions;
}

/** Stored results may include zero padding. Only actual finish slots and explicit corrections establish a count. */
function countResultShots(
  shots: DirectorVistaResultProjection['shots'],
  score: Lane['score'],
  layout: Layout,
): number | null {
  if (!score) return null;
  const positions = new Set<number>();
  for (const stage of score.stages) {
    for (const series of stage.series) {
      const slot = layout.slot(stage.stageIndex, series.seriesIndex);
      if (slot) series.shots.forEach((_, index) => positions.add(slot.shotOffset + index));
    }
  }
  if (positions.size !== score.totalShotCount) return null;
  return shots.filter(
    (shot) =>
      shot.sourceShotId !== null ||
      shot.corrected ||
      (shot.sourceShotIndex !== null && positions.has(shot.sourceShotIndex)),
  ).length;
}

/** Preserve physical observations alongside the corrected result without counting a source shot twice. */
export function reconcileResultShots(
  participant: VistaParticipant,
  projection: DirectorVistaResultProjection,
  score: Lane['score'],
  observations: ReadonlyMap<string, CompetitionShotObservation>,
  layout: Layout,
): void {
  const byId = new Map(participant.shots.filter((shot) => shot.mode === 'match').map((shot) => [shot.id, shot]));
  const saved = participant.dataState === 'saved';
  const byOriginalPosition = saved ? originalPositions(byId.values(), observations, layout) : new Map<number, Shot>();
  const unidentifiedShots = projection.shots.some(
    (shot) => shot.sourceShotId === null && shot.sourceShotIndex === null && !shot.corrected,
  );
  if (unidentifiedShots) participant.historyComplete = false;
  participant.shotCount = saved && !unidentifiedShots ? countResultShots(projection.shots, score, layout) : null;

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
