// SPDX-License-Identifier: Apache-2.0
import { compareUtcInstants } from '@/main/domain/compareUtcInstants';

import type { Competition, Lane } from './VistaSourceModel';

export type ReportedLane = Lane & { competitionState: NonNullable<Lane['competitionState']> };
export type ScoredLane = ReportedLane & { score: NonNullable<Lane['score']> };

/** Check the two live streams together. Saved data can be displayed but cannot confirm a current report. */
export function hasCurrentScore(competition: Competition, lane: Lane | undefined): lane is ScoredLane {
  return (
    lane?.competitionState?.competitionId === competition.competitionId &&
    lane.score?.competitionId === competition.competitionId &&
    lane.score.sessionId === lane.competitionState.sessionId &&
    lane.score.acc === competition.acc
  );
}

type Publication = { readonly publishedAt: string };

function keepPrior(prior: Publication | null | undefined, current: Publication | null | undefined): boolean {
  if (!prior) return false;
  if (!current) return true;
  return prior.publishedAt !== current.publishedAt && compareUtcInstants(prior.publishedAt, current.publishedAt) > 0;
}

/** Do not freeze a run if either reset stream would be superseded by a saved publication. */
export function hasResetScore(
  competition: Competition,
  lane: Lane | undefined,
  prior: Lane | undefined,
): lane is ScoredLane {
  return (
    hasCurrentScore(competition, lane) &&
    lane.score.totalShotCount === 0 &&
    !keepPrior(prior?.competitionState, lane.competitionState) &&
    !keepPrior(prior?.score, lane.score)
  );
}

/** Each MQTT stream advances independently. Only the competition's own scores and assignments apply. */
export function retainedVistaLane(competitionId: string, lane: Lane, prior: Lane | undefined): ReportedLane | null {
  if (lane.competitionState?.competitionId !== competitionId) return null;
  const next = {
    ...lane,
    competitionState: lane.competitionState,
    score: lane.score?.competitionId === competitionId ? lane.score : null,
    assignment: lane.assignment?.competitionId === competitionId ? lane.assignment : null,
  };
  for (const key of ['competitionState', 'score', 'assignment', 'safetyState'] as const) {
    const oldValue = prior?.[key];
    if (keepPrior(oldValue, next[key])) Object.assign(next, { [key]: oldValue });
  }
  return next;
}

export function scoreWasReset(competition: Competition, prior: Lane | undefined, next: ReportedLane): boolean {
  return (
    competition.phase === 'NOT_STARTED' &&
    !!prior?.score &&
    prior.score.totalShotCount > 0 &&
    next.score?.totalShotCount === 0 &&
    next.score.sessionId === prior.score.sessionId
  );
}
