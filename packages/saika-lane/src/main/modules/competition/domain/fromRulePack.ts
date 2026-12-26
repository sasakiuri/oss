// SPDX-License-Identifier: Apache-2.0
import {
  projectRulePackMetadata,
  ruleSeriesMetadata,
  ruleStageOverrides,
  type RulePack,
  type RuleStage,
} from '@sasakiuri/saika-rules';

import type { CompetitionTypeDefinition, SeriesDefinition } from './CompetitionTypeDefinition';

/** Adapts application-neutral rule capabilities to Lane's local state machine. */
export function competitionTypeFromRulePack(pack: RulePack): CompetitionTypeDefinition {
  const stages = pack.capabilities.courseOfFire.stages;
  const shotsPerSeries = stages
    .filter((stage) => stage.phase === 'MATCH')
    .flatMap((stage) => stage.series)
    .find((series) => series.shots > 0)?.shots;
  if (shotsPerSeries === undefined) throw new Error(`Rule Pack ${pack.id} has no scored series`);
  const { event, roundName, target, execution } = projectRulePackMetadata(pack);

  return {
    ...event,
    discipline: pack.discipline,
    ...target,
    ...execution,
    config: {
      round: pack.round,
      ...(pack.capabilities.estComplaints ? { estComplaints: pack.capabilities.estComplaints } : {}),
      rulePackIdentity: event.rulePackIdentity,
      ...(pack.capabilities.qualificationMalfunction
        ? { qualificationMalfunction: pack.capabilities.qualificationMalfunction }
        : {}),
      name: roundName,
      shotsPerSeries,
      acc: pack.capabilities.scoring.mode,
      ...target,
      ...execution,
      stages: stages.map((stage) => ({
        id: stage.id,
        name: stage.name,
        scored: stage.phase === 'MATCH',
        series: stage.series.map((series) => toSeriesDefinition(stage, series)),
        ...(stage.timer.mode === 'stage' && !stage.series.some((series) => series.timedTargetProgramId)
          ? { timer: { durationSeconds: stage.timer.durationSeconds } }
          : {}),
        requiresNewSession: stage.requiresNewSession,
        ...ruleStageOverrides(stage),
      })),
    },
  };
}

function toSeriesDefinition(stage: RuleStage, series: RuleStage['series'][number]): SeriesDefinition {
  const metadata = ruleSeriesMetadata(series);
  if (series.timedTargetProgramId) return { maxShots: series.shots, ...metadata };
  switch (stage.timer.mode) {
    case 'series':
      return { maxShots: series.shots, timer: { durationSeconds: stage.timer.durationSeconds }, ...metadata };
    case 'shot':
      return { maxShots: series.shots, shotTimer: { durationSeconds: stage.timer.durationSeconds }, ...metadata };
    case 'stage':
      return { maxShots: series.shots, ...metadata };
  }
}
