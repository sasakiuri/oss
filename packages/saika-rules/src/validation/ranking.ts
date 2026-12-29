import type { FinalRankingCheckpoint, RulePack } from '../RulePackDefinition';

import { validateNonNegativeInteger, validatePositiveInteger, validateText } from './primitives';

export function validateFinalRankingCheckpoints(pack: RulePack): void {
  const { ranking, courseOfFire, team } = pack.capabilities;
  const { stage1Shots, finalCheckpoints: checkpoints } = ranking;
  if (stage1Shots === undefined && checkpoints === undefined) return;
  const seriesEnds = matchSeriesEnds(pack);
  if (stage1Shots !== undefined) {
    validateNonNegativeInteger(stage1Shots, 'ranking.stage1Shots');
    if (stage1Shots > ranking.totalShots) throw new Error('ranking.stage1Shots cannot exceed the course of fire');
    // Director splits Final results into complete series on either side of this boundary.
    if (
      pack.round === 'FINAL' &&
      stage1Shots > 0 &&
      ![...seriesEnds.values()].some((ends) => ends.includes(stage1Shots))
    ) {
      throw new Error('ranking.stage1Shots must end at a match series boundary');
    }
  }
  if (checkpoints === undefined) return;
  if (pack.round !== 'FINAL' || ranking.strategy !== 'FINAL_SCORE') {
    throw new Error('ranking.finalCheckpoints is only valid for Finals');
  }
  if (!Array.isArray(checkpoints) || checkpoints.length === 0) {
    throw new Error('ranking.finalCheckpoints must contain a placing for second place');
  }
  // Each gate retires one athlete or team, leaving the winner without a gate.
  const maximum = courseOfFire.maximumParticipants;
  if (maximum !== undefined && checkpoints.length + 1 !== maximum / (team?.membersPerTeam ?? 1)) {
    throw new Error('ranking.finalCheckpoints must cover the full starting field');
  }
  let previousShot = 0;
  for (const [index, checkpoint] of checkpoints.entries()) {
    validatePositiveInteger(checkpoint.afterMatchShot, 'ranking.finalCheckpoints.afterMatchShot');
    if (checkpoint.afterMatchShot > ranking.totalShots) {
      throw new Error('ranking.finalCheckpoints cannot exceed the course of fire');
    }
    if (checkpoint.afterMatchShot < previousShot) {
      throw new Error('ranking.finalCheckpoints must be ordered by match shot');
    }
    if (checkpoint.rank !== checkpoints.length + 1 - index) {
      throw new Error('ranking.finalCheckpoints ranks must descend one at a time to second place');
    }
    validateFinalTieResolution(seriesEnds, checkpoint);
    previousShot = checkpoint.afterMatchShot;
  }
  // Second place decides the winner. Director considers the ranking
  // complete at this checkpoint and requires a full course for the winner.
  if (previousShot !== ranking.totalShots) {
    throw new Error('ranking.finalCheckpoints must decide second place at the end of the course of fire');
  }
}

/** Keep the original series indices, including the gaps left by changeover and sighting periods. */
function matchSeriesEnds(pack: RulePack) {
  const ends = new Map<string, (number | undefined)[]>();
  let shots = 0;
  for (const stage of pack.capabilities.courseOfFire.stages) {
    if (stage.phase !== 'MATCH') continue;
    ends.set(
      stage.id,
      stage.series.map((series) => {
        if ((series.purpose ?? 'MATCH') !== 'MATCH' || series.shots === 0) return undefined;
        shots += series.shots;
        return shots;
      }),
    );
  }
  return ends;
}

function validateFinalTieResolution(
  seriesEnds: ReturnType<typeof matchSeriesEnds>,
  checkpoint: FinalRankingCheckpoint,
): void {
  const resolution = checkpoint.tieResolution;
  if (resolution === undefined || resolution?.type === 'SHOOT_OFF') return;
  if (resolution?.type === 'FINAL_START_NUMBER' && resolution.lowerNumberRanksHigher === true) return;
  if (resolution?.type !== 'COUNTBACK_FOR_EXACT_TIE' || resolution.otherwise !== 'SHOOT_OFF') {
    throw new Error('Unsupported Final tie resolution');
  }
  if (
    !Number.isInteger(resolution.athleteCount) ||
    resolution.athleteCount < 2 ||
    resolution.athleteCount > checkpoint.rank
  ) {
    throw new Error('Final countback athleteCount must be an integer between two and the checkpoint rank');
  }
  if (resolution.criteria.length === 0) throw new Error('Final countback criteria must not be empty');
  for (const criterion of resolution.criteria) {
    if (criterion.type !== 'SERIES_TOTAL' && criterion.type !== 'REVERSE_SHOTS') {
      throw new Error('Unsupported Final countback criterion');
    }
    validateText(criterion.stageId, 'Final countback stageId');
    validateNonNegativeInteger(criterion.seriesIndex, 'Final countback seriesIndex');
    const lastShot = seriesEnds.get(criterion.stageId)?.[criterion.seriesIndex];
    if (lastShot === undefined || lastShot > checkpoint.afterMatchShot) {
      throw new Error(`Final countback references unavailable series ${criterion.stageId}/${criterion.seriesIndex}`);
    }
  }
}

export function validateShotResultProjection(pack: RulePack): void {
  const projection = pack.capabilities.resultProjection;
  if (projection === undefined) return;
  if (projection?.type !== 'HIT_MISS') throw new Error('resultProjection.type must be HIT_MISS');
  if (projection.source !== 'EFFECTIVE_SCORE_X10') {
    throw new Error('resultProjection.source must be EFFECTIVE_SCORE_X10');
  }
  if (projection.displayUnit !== 'HITS') throw new Error('resultProjection.displayUnit must be HITS');
  if (projection.preserveSourceScore !== true) throw new Error('resultProjection.preserveSourceScore must be true');
  if (pack.capabilities.scoring.mode !== 'DECIMAL' || pack.capabilities.scoring.precision !== 1) {
    throw new Error('HIT_MISS result projection requires DECIMAL source scoring');
  }
  validateNonNegativeInteger(projection.hitThresholdX10, 'resultProjection.hitThresholdX10');
  if (projection.hitThresholdX10 > 109) {
    throw new Error('resultProjection.hitThresholdX10 must not exceed 109');
  }
  if (projection.hitValueX10 !== 10 || projection.missValueX10 !== 0) {
    throw new Error('HIT_MISS result projection must score one point per hit and zero per miss');
  }
  validateText(projection.ruleReference, 'resultProjection.ruleReference');
}
