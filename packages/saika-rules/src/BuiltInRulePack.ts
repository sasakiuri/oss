// SPDX-License-Identifier: Apache-2.0
import { defineRulePack, type RulePack, type RuleStage } from './RulePack';
import type { ScoringGaugeProfileId } from './ScoringGaugeProfile';
import type { TargetDiscipline, TargetScoringProfileId } from './TargetScoringProfile';

export type BuiltInStage = RuleStage & {
  readonly targetProfileId?: TargetScoringProfileId;
  readonly scoringGaugeProfileId?: ScoringGaugeProfileId;
};

type BuiltInRulePack = RulePack & {
  readonly discipline: TargetDiscipline;
  readonly capabilities: {
    readonly target: {
      readonly scoringProfileId: TargetScoringProfileId;
      readonly scoringGaugeProfileId?: ScoringGaugeProfileId;
    };
    readonly courseOfFire: {
      readonly stages: readonly BuiltInStage[];
    };
  };
};

/** Shipped packs select registered profiles. External packs can still name their own. */
export const defineBuiltInRulePack: (pack: BuiltInRulePack) => RulePack = defineRulePack;
