// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  identifyRulePack,
  ISSF_2026_AR60,
  ISSF_2026_P25_FINAL,
  ISSF_2026_R3P60_ELIMINATION,
  ISSF_2026_R3P_FINAL,
  ISSF_2026_RULE_PACKS,
  JRSF_2026_RULE_PACKS,
  projectRulePackMetadata,
  ruleSeriesMetadata,
  ruleStageOverrides,
} from '../src';

describe('shared competition metadata', () => {
  it.each([...ISSF_2026_RULE_PACKS, ...JRSF_2026_RULE_PACKS])('binds $id to its exact source', (pack) => {
    const { event, target, execution } = projectRulePackMetadata(pack);
    expect(event).toStrictEqual({
      id: pack.eventCode,
      name: pack.displayName,
      rulePackId: pack.id,
      rulePackIdentity: identifyRulePack(pack),
    });
    expect(target.targetProfileId).toBe(pack.capabilities.target.scoringProfileId);
    expect(target.scoringGaugeProfileId).toBe(pack.capabilities.target.scoringGaugeProfileId);
    expect(execution.timedTarget).toBe(pack.capabilities.timedTarget);
    expect(execution.resultProjection).toBe(pack.capabilities.resultProjection);
  });

  it('preserves the round names used in saved configurations', () => {
    expect(projectRulePackMetadata(ISSF_2026_AR60).roundName).toBe('Qualification');
    expect(projectRulePackMetadata(ISSF_2026_R3P60_ELIMINATION).roundName).toBe('Elimination');
    expect(projectRulePackMetadata(ISSF_2026_P25_FINAL).roundName).toBe('Final');
  });

  it('omits absent settings without adding inferred defaults or undefined fields', () => {
    const { target, execution } = projectRulePackMetadata({
      ...ISSF_2026_AR60,
      capabilities: { ...ISSF_2026_AR60.capabilities, target: { scoringProfileId: 'local' } },
    });
    expect(target).toStrictEqual({ targetProfileId: 'local' });
    expect(execution).toStrictEqual({});
    const stage = ISSF_2026_AR60.capabilities.courseOfFire.stages[0]!;
    expect(ruleStageOverrides(stage)).toStrictEqual({});
    expect(ruleSeriesMetadata(stage.series[0]!)).toStrictEqual({});
  });

  it('keeps explicit gauge and face overrides independent of the sighting and match programs', () => {
    const stage = ISSF_2026_P25_FINAL.capabilities.courseOfFire.stages[1]!;
    expect(ruleStageOverrides({ ...stage, scoringGaugeProfileId: 'custom' })).toStrictEqual({
      seriesTransition: 'OFFICIAL_COMMAND',
      targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026',
      scoringGaugeProfileId: 'custom',
      sightingTimedTargetProgramId: 'P25_FINAL_SIGHTING_RAPID_3_7',
    });
    expect(ruleSeriesMetadata(stage.series[0]!)).toStrictEqual({
      label: 'Final series 1',
      timedTargetProgramId: 'P25_FINAL_MATCH_RAPID_3_7',
    });
  });

  it('retains athlete-controlled changeovers without carrying a shot-count field', () => {
    const series = ISSF_2026_R3P_FINAL.capabilities.courseOfFire.stages[1]!.series[2]!;
    expect(ruleSeriesMetadata(series)).toStrictEqual({
      label: 'Standing changeover and sighting',
      position: 'STANDING',
      purpose: 'POSITION_CHANGE_AND_SIGHTING',
      targetModeControl: 'ATHLETE',
    });
  });
});
