// SPDX-License-Identifier: Apache-2.0
import { parseScoringGaugeProfileId, parseTargetScoringProfileId } from '@sasakiuri/saika-rules';

import { ImpactPoint } from './ImpactPoint';
import { Mode } from './Mode';
import { Score } from './Score';
import { Shot } from './Shot';
import type { ShotCompetitionContext } from './ShotCompetitionContext';

/**
 * The JSON form of one shot that a qualification recovery adjudication keeps as evidence. Stored adjudications
 * hold it, so its fields and their order stay as they are.
 */
export interface ShotSnapshot {
  id: string;
  impactPoint: { x: number; y: number } | null;
  score: number;
  mode: 'SIGHTING' | 'MATCH';
  timestamp: string;
  shotNumber: number;
  seriesNumber: number;
  innerTen: boolean;
  deviceScore: number | null;
  calculatedScore: number;
  receivedAt: string;
  sourceObservationId: string | null;
  targetProfileId: string | null;
  scoringGaugeProfileId: string | null;
  competitionContext?: ShotCompetitionContext;
}

export function toShotSnapshot(shot: Shot): ShotSnapshot {
  return {
    id: shot.id,
    impactPoint: shot.impactPoint ? { x: shot.impactPoint.x, y: shot.impactPoint.y } : null,
    score: shot.score.value,
    mode: shot.mode.value,
    timestamp: shot.timestamp.toISOString(),
    shotNumber: shot.shotNumber,
    seriesNumber: shot.seriesNumber,
    innerTen: shot.innerTen,
    deviceScore: shot.deviceScore?.value ?? null,
    calculatedScore: shot.calculatedScore.value,
    receivedAt: shot.receivedAt.toISOString(),
    sourceObservationId: shot.sourceObservationId ?? null,
    targetProfileId: shot.targetProfileId ?? null,
    scoringGaugeProfileId: shot.scoringGaugeProfileId ?? null,
    ...(shot.competitionContext ? { competitionContext: shot.competitionContext } : {}),
  };
}

export function fromShotSnapshot(snapshot: ShotSnapshot): Shot {
  return Shot.reconstruct({
    id: snapshot.id,
    impactPoint: snapshot.impactPoint ? new ImpactPoint(snapshot.impactPoint.x, snapshot.impactPoint.y) : null,
    score: new Score(snapshot.score),
    mode: Mode.fromValue(snapshot.mode),
    timestamp: new Date(snapshot.timestamp),
    shotNumber: snapshot.shotNumber,
    seriesNumber: snapshot.seriesNumber,
    innerTen: snapshot.innerTen,
    competitionContext: snapshot.competitionContext,
    ...(snapshot.deviceScore !== null ? { deviceScore: new Score(snapshot.deviceScore) } : {}),
    calculatedScore: new Score(snapshot.calculatedScore),
    receivedAt: new Date(snapshot.receivedAt),
    ...(snapshot.sourceObservationId ? { sourceObservationId: snapshot.sourceObservationId } : {}),
    ...(snapshot.targetProfileId !== null
      ? { targetProfileId: parseTargetScoringProfileId(snapshot.targetProfileId) }
      : {}),
    ...(snapshot.scoringGaugeProfileId !== null
      ? { scoringGaugeProfileId: parseScoringGaugeProfileId(snapshot.scoringGaugeProfileId) }
      : {}),
  });
}
