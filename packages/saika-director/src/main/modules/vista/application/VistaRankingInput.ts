// SPDX-License-Identifier: Apache-2.0
import type { VistaParticipant } from '@sasakiuri/saika-protocol/Vista';

import type { CompetitionShotObservation } from '@/main/modules/mqtt';
import { assembleRankingEvidence } from '@/main/modules/results';
import type { QualificationRankingInput } from '@/shared/competitionTypes';

import { indexShotDeliveries } from './VistaParticipantShots';
import { indexFirstById } from './VistaResultIndex';
import type { DirectorVistaResultProjection, Lane, SavedSource } from './VistaSourceModel';

function laneEvidence(
  participant: VistaParticipant,
  lane: Lane | undefined,
  byShotId: ReadonlyMap<string, readonly CompetitionShotObservation[]>,
) {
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
  // Keep all deliveries in journal order, including replays on another Lane.
  const deliveries: CompetitionShotObservation[] = [];
  for (const shot of participant.shots) {
    if (shot.mode !== 'match' || !shot.recorded) continue;
    for (const delivery of byShotId.get(shot.id) ?? []) deliveries.push(delivery);
  }
  return {
    seriesScores: participant.series.map((series) => series.total ?? 0),
    shots: series.flatMap((entry) => entry.scoresX10.map((score) => score / 10)),
    rankingShots: assembleRankingEvidence(series, deliveries),
  };
}

/** Resolve evidence only for tied totals. Keep caches local to this ranking so later deliveries are visible. */
export function createRankingInputReader(
  source: Pick<SavedSource, 'lanes'>,
  observations: readonly CompetitionShotObservation[],
  projections: readonly DirectorVistaResultProjection[],
) {
  const inputs = new Map<string, QualificationRankingInput>();
  let official: ReadonlyMap<string, DirectorVistaResultProjection> | undefined;
  let lanes: ReadonlyMap<string, Lane> | undefined;
  let byShotId: ReturnType<typeof indexShotDeliveries> | undefined;

  return (participant: VistaParticipant): QualificationRankingInput => {
    const previous = inputs.get(participant.id);
    if (previous) return previous;

    official ??= indexFirstById(projections, (result) => result.participantId);
    const projection = official.get(participant.id);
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
      lanes ??= indexFirstById(source.lanes, (lane) => lane.laneId);
      byShotId ??= indexShotDeliveries(observations);
      value = { totalScore, familyName, ...laneEvidence(participant, lanes.get(participant.laneId), byShotId) };
    }
    inputs.set(participant.id, value);
    return value;
  };
}
