// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import {
  TARGET_DISCIPLINES,
  getDefaultTargetScoringProfile,
  getScoringGaugeRadiusMm,
  getTargetRingRadii,
  isTargetDiscipline,
  targetFaceGeometry,
  getScoringGaugeProfile,
  getTargetScoringProfile,
  knownScoringGaugeProfileId,
  knownTargetProfileId,
  parseScoringGaugeProfileId,
  parseTargetScoringProfileId,
  SCORING_GAUGE_PROFILES,
  TARGET_SCORING_PROFILES,
} from '../src';

describe('TargetScoringProfile registry', () => {
  it('keeps ISSF authority metadata with each rules-derived profile', () => {
    const profile = getTargetScoringProfile('ISSF_AIR_PISTOL_10M_2026');

    expect(profile.authority.organization).toBe('ISSF');
    expect(profile.authority.ruleRefs).toContain('6.3.4.6');
    expect(profile.innerTenRule).toEqual({ type: 'FIXED_CENTER_RADIUS', radiusMm: 4.75 });
  });

  it('keeps beam-pistol inner-ten rules independent from ISSF air pistol', () => {
    expect(getDefaultTargetScoringProfile('BEAM_PISTOL_10M').innerTenRule).toEqual({
      type: 'FIXED_CENTER_RADIUS',
      radiusMm: 5,
    });
    expect(getDefaultTargetScoringProfile('AIR_PISTOL_10M').innerTenRule).toEqual({
      type: 'FIXED_CENTER_RADIUS',
      radiusMm: 4.75,
    });
  });

  it('exposes distinct precision and rapid-fire 25m target faces', () => {
    const precision = getTargetScoringProfile('ISSF_PISTOL_25M_PRECISION_2026');
    const rapid = getTargetScoringProfile('ISSF_PISTOL_25M_RAPID_FIRE_2026');

    expect(precision.ringLines.map((ring) => ring.radiusMm)).toEqual([25, 50, 75, 100, 125, 150, 175, 200, 225, 250]);
    expect(rapid.ringLines.map((ring) => ring.radiusMm)).toEqual([50, 90, 130, 170, 210, 250]);
  });

  it('keeps the decimal Finals source face independent from qualification scoring', () => {
    const qualification = getTargetScoringProfile('ISSF_PISTOL_25M_RAPID_FIRE_2026');
    const finalSource = getTargetScoringProfile('ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026');

    expect(qualification.granularity).toBe('INTEGER');
    expect(finalSource.granularity).toBe('DECIMAL');
    expect(finalSource.ringLines).toEqual(qualification.ringLines);
    expect(finalSource.authority.ruleRefs).toEqual(expect.arrayContaining(['6.17.4(d)', '6.17.5(c)']));
  });

  it('is deeply immutable at the profile boundary', () => {
    const profile = TARGET_SCORING_PROFILES.ISSF_RIFLE_50M_2026;

    expect(Object.isFrozen(profile)).toBe(true);
    expect(Object.isFrozen(profile.ringLines)).toBe(true);
    expect(Object.isFrozen(profile.authority.ruleRefs)).toBe(true);
    expect(Object.isFrozen(profile.innerTenRule)).toBe(true);
  });

  it('keeps scoring gauges independent from reusable 25m target faces', () => {
    const target = getTargetScoringProfile('ISSF_PISTOL_25M_PRECISION_2026');
    const smallbore = getScoringGaugeProfile('ISSF_SMALLBORE_5_60_2026');
    const centreFire = getScoringGaugeProfile('ISSF_CENTER_FIRE_9_65_2026');

    expect(target.defaultScoringGaugeProfileId).toBe(smallbore.id);
    expect(target.innerTenRule).toEqual({ type: 'SCORING_GAUGE_TOUCHES_RING', ringRadiusMm: 12.5 });
    expect(smallbore.diameterMm).toBe(5.6);
    expect(centreFire.diameterMm).toBe(9.65);
    expect(centreFire.authority.ruleRefs).toContain('Paper Target Scoring 1.4.1');
    expect(Object.isFrozen(SCORING_GAUGE_PROFILES.ISSF_CENTER_FIRE_9_65_2026.authority.ruleRefs)).toBe(true);
  });
});

describe('known profile IDs', () => {
  it('keeps a known ID and drops a missing or unknown one', () => {
    expect(knownTargetProfileId('ISSF_AIR_PISTOL_10M_2026')).toBe('ISSF_AIR_PISTOL_10M_2026');
    expect(knownTargetProfileId('UNKNOWN')).toBeUndefined();
    expect(knownTargetProfileId('')).toBeUndefined();
    expect(knownTargetProfileId(undefined)).toBeUndefined();
    expect(knownScoringGaugeProfileId('ISSF_SMALLBORE_5_60_2026')).toBe('ISSF_SMALLBORE_5_60_2026');
    expect(knownScoringGaugeProfileId('UNKNOWN')).toBeUndefined();
    expect(knownScoringGaugeProfileId(undefined)).toBeUndefined();
  });

  it('parses a recorded profile id and throws for one Lane does not know', () => {
    expect(parseTargetScoringProfileId('ISSF_AIR_RIFLE_10M_2026')).toBe('ISSF_AIR_RIFLE_10M_2026');
    expect(() => parseTargetScoringProfileId('UNKNOWN')).toThrow('Unknown target scoring profile: UNKNOWN');
    expect(parseScoringGaugeProfileId('ISSF_AIR_4_50_2026')).toBe('ISSF_AIR_4_50_2026');
    expect(() => parseScoringGaugeProfileId('')).toThrow('Unknown scoring gauge profile: ');
  });
});

describe('target face geometry', () => {
  it.each([
    ['JRSF_BEAM_RIFLE_10M', 4],
    ['JRSF_BEAM_PISTOL_10M', 7],
    ['ISSF_AIR_RIFLE_10M_2026', 4],
    ['ISSF_AIR_PISTOL_10M_2026', 7],
    ['ISSF_RIFLE_50M_2026', 4],
    ['ISSF_RIFLE_300M_2026', 5],
    ['ISSF_PISTOL_50M_2026', 7],
    ['ISSF_PISTOL_25M_PRECISION_2026', 7],
    // Kept equal to the precision face until the rapid-fire aiming black is confirmed.
    ['ISSF_PISTOL_25M_RAPID_FIRE_2026', 7],
    ['ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026', 7],
  ] as const)('starts the aiming black of %s at ring %i', (id, score) => {
    expect(getTargetScoringProfile(id).aimingBlackFromScore).toBe(score);
  });

  it('gives a face its ring, aiming black, outer and default gauge diameters in the shot frame', () => {
    expect(targetFaceGeometry('ISSF_AIR_PISTOL_10M_2026')).toEqual({
      profileId: 'ISSF_AIR_PISTOL_10M_2026',
      unit: 'mm',
      origin: 'center',
      xDirection: 'right',
      yDirection: 'up',
      rings: [11.5, 27.5, 43.5, 59.5, 75.5, 91.5, 107.5, 123.5, 139.5, 155.5].map((diameter, index) => ({
        score: 10 - index,
        diameter,
      })),
      blackDiameter: 59.5,
      outerDiameter: 155.5,
      shotDiameter: 4.5,
    });
    expect(targetFaceGeometry('JRSF_BEAM_RIFLE_10M')).toMatchObject({
      blackDiameter: 31,
      outerDiameter: 46,
      shotDiameter: 6,
    });
    expect(targetFaceGeometry('ISSF_AIR_RIFLE_10M_2026')).not.toBe(targetFaceGeometry('ISSF_AIR_RIFLE_10M_2026'));
  });

  it('names the disciplines faces belong to and their ring radii and gauge radii', () => {
    expect(TARGET_DISCIPLINES.every(isTargetDiscipline)).toBe(true);
    expect(isTargetDiscipline('SHOTGUN')).toBe(false);
    expect(getTargetRingRadii(getTargetScoringProfile('ISSF_PISTOL_25M_RAPID_FIRE_2026'))).toEqual({
      5: 250,
      6: 210,
      7: 170,
      8: 130,
      9: 90,
      10: 50,
    });
    expect(getScoringGaugeRadiusMm('ISSF_CENTER_FIRE_9_65_2026')).toBe(4.825);
  });
});
