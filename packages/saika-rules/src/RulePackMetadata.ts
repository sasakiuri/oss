// SPDX-License-Identifier: Apache-2.0
import type { CompetitionRound, RulePack, RuleSeries, RuleStage } from './RulePack';
import { identifyRulePack } from './RulePackIdentity';

const roundNames = {
  ELIMINATION: 'Elimination',
  QUALIFICATION: 'Qualification',
  FINAL: 'Final',
} as const satisfies Record<CompetitionRound, string>;

/** Common definition fields. Keep the original pack as the source of the exact identity. */
export function projectRulePackMetadata(pack: RulePack) {
  const { target, timedTarget, resultProjection } = pack.capabilities;
  return {
    event: {
      id: pack.eventCode,
      name: pack.displayName,
      rulePackId: pack.id,
      rulePackIdentity: identifyRulePack(pack),
    },
    roundName: roundNames[pack.round],
    target: {
      targetProfileId: target.scoringProfileId,
      ...(target.scoringGaugeProfileId ? { scoringGaugeProfileId: target.scoringGaugeProfileId } : {}),
    },
    execution: {
      ...(timedTarget ? { timedTarget } : {}),
      ...(resultProjection ? { resultProjection } : {}),
    },
  } as const;
}

/** Only explicit overrides belong in a stage. Inherited target settings must stay absent. */
export function ruleStageOverrides(stage: RuleStage) {
  return {
    ...(stage.seriesTransition ? { seriesTransition: stage.seriesTransition } : {}),
    ...(stage.targetProfileId ? { targetProfileId: stage.targetProfileId } : {}),
    ...(stage.scoringGaugeProfileId ? { scoringGaugeProfileId: stage.scoringGaugeProfileId } : {}),
    ...(stage.sightingTimedTargetProgramId ? { sightingTimedTargetProgramId: stage.sightingTimedTargetProgramId } : {}),
  } as const;
}

/** Each application maps shot counts and timers to its own representation. */
export function ruleSeriesMetadata(series: RuleSeries) {
  return {
    ...(series.label ? { label: series.label } : {}),
    ...(series.position ? { position: series.position } : {}),
    ...(series.purpose ? { purpose: series.purpose } : {}),
    ...(series.targetModeControl ? { targetModeControl: series.targetModeControl } : {}),
    ...(series.timedTargetProgramId ? { timedTargetProgramId: series.timedTargetProgramId } : {}),
  } as const;
}
