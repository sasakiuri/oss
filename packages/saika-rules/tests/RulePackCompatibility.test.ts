import { describe, expect, it } from 'vitest';

import {
  canonicalJson,
  defineRulePack,
  getScoringGaugeProfile,
  getTargetScoringProfile,
  parseScoringGaugeProfileId,
  parseTargetScoringProfileId,
  SCORING_GAUGE_PROFILES,
  TARGET_SCORING_PROFILES,
  identifyRulePack,
  ISSF_2026_AR60,
  ISSF_2026_AR60_FINAL,
  ISSF_2026_P25,
  ISSF_2026_P25_FINAL,
  ISSF_2026_RFPM_FINAL,
  ISSF_2026_R3P_FINAL,
  ISSF_2026_RULE_PACKS,
  JRSF_2026_RULE_PACKS,
  type RulePack,
} from '../src';
import { defineRulePack as defineFromLegacyPath } from '../src/RulePack';

describe('Rule Pack compatibility', () => {
  it('looks up each shipped profile by its own ID', () => {
    for (const [key, profile] of Object.entries(SCORING_GAUGE_PROFILES)) expect(profile.id).toBe(key);
    for (const [key, profile] of Object.entries(TARGET_SCORING_PROFILES)) {
      expect(profile.id).toBe(key);
      expect(getScoringGaugeProfile(profile.defaultScoringGaugeProfileId).compatibleDisciplines).toContain(
        profile.discipline,
      );
    }
  });

  it.each([...ISSF_2026_RULE_PACKS, ...JRSF_2026_RULE_PACKS])(
    'selects compatible targets and gauges for every stage of $id',
    (pack) => {
      const { target, courseOfFire } = pack.capabilities;
      function verify(faceId: string, gaugeId?: string) {
        const face = getTargetScoringProfile(parseTargetScoringProfileId(faceId));
        expect(face.discipline).toBe(pack.discipline);
        const gauge = getScoringGaugeProfile(parseScoringGaugeProfileId(gaugeId ?? face.defaultScoringGaugeProfileId));
        expect(gauge.compatibleDisciplines).toContain(pack.discipline);
      }
      verify(target.scoringProfileId, target.scoringGaugeProfileId);
      for (const stage of courseOfFire.stages) {
        verify(
          stage.targetProfileId ?? target.scoringProfileId,
          stage.scoringGaugeProfileId ?? target.scoringGaugeProfileId,
        );
      }
    },
  );

  it('retains the identity of every shipped pack used by stored results and MQTT bindings', () => {
    expect(ISSF_2026_RULE_PACKS.map(identifyRulePack)).toMatchSnapshot();
  });

  it.each([ISSF_2026_P25_FINAL, ISSF_2026_RFPM_FINAL, ISSF_2026_R3P_FINAL])(
    'keeps the command windows and all seven retirement decisions aligned for $id',
    (pack) => {
      const { commands, courseOfFire, ranking } = pack.capabilities;
      const steps = commands!.finalScript!.main;
      const points = steps.flatMap(({ effect }) => (effect.type === 'CHECKPOINT' ? [effect.afterMatchShot] : []));
      expect(points).toHaveLength(7);
      expect(points).toEqual(ranking.finalCheckpoints!.map((point) => point.afterMatchShot));
      const series = new Set<string>();
      for (const { effect } of steps) {
        if ((effect.type !== 'RUN_TIMED_TARGET' && effect.type !== 'OPEN_FIRING') || !effect.target) continue;
        const { stageId, stageIndex, seriesIndex, seriesCount = 1 } = effect.target;
        const stage = courseOfFire.stages[stageIndex]!;
        expect(stage.id).toBe(stageId);
        const shots = stage.series
          .slice(seriesIndex, seriesIndex + seriesCount)
          .reduce((total, item) => total + item.shots, 0);
        expect(effect.shotsPerParticipant).toBe(shots);
        if (effect.purpose === 'MATCH')
          for (let i = 0; i < seriesCount; i++) series.add(`${stageId}:${seriesIndex + i}`);
      }
      for (const [index, { effect }] of steps.entries()) {
        if (effect.type !== 'RUN_TIMED_TARGET' || !effect.target) continue;
        const { stageIndex, seriesIndex } = effect.target;
        const stage = courseOfFire.stages[stageIndex]!;
        expect(effect.programId).toBe(
          effect.purpose === 'SIGHTING'
            ? stage.sightingTimedTargetProgramId
            : stage.series[seriesIndex]!.timedTargetProgramId,
        );
        expect(steps[index + 2]!.timing).toMatchObject({
          mode: 'TIME_OR_ALL_SHOTS',
          shotsPerParticipant: effect.shotsPerParticipant,
        });
      }
      for (const [index, { effect }] of steps.entries()) {
        if (effect.type !== 'OPEN_FIRING' || !effect.target) continue;
        const { timer } = courseOfFire.stages[effect.target.stageIndex]!;
        const { durationSeconds } = timer;
        expect(effect.durationSeconds).toBe(durationSeconds);
        const stop = steps.slice(index + 1).find((item) => item.effect.type === 'CLOSE_FIRING')!;
        expect(stop.effect).toMatchObject({ target: effect.target });
        expect(stop.timing).toEqual(
          timer.mode === 'stage'
            ? { mode: 'SCHEDULED_START_OFFSET', offsetSeconds: durationSeconds }
            : { mode: 'TIME_OR_ALL_SHOTS', durationSeconds, shotsPerParticipant: effect.shotsPerParticipant },
        );
      }
      expect(series.size).toBe(ranking.totalSeries);
    },
  );

  it('aligns the preparation timer, warning and firing window in all six 10m finals', () => {
    const finals = [...ISSF_2026_RULE_PACKS, ...JRSF_2026_RULE_PACKS].filter(
      (pack) => pack.round === 'FINAL' && pack.discipline.endsWith('_10M'),
    );
    expect(finals).toHaveLength(6);
    for (const {
      capabilities: { courseOfFire, commands },
    } of finals) {
      const preparation = courseOfFire.stages[0]!;
      expect(preparation.phase).toBe('PREPARATION');
      expect(preparation.timer.durationSeconds).toBe(300);
      expect(commands?.preparationAndSightingSeconds).toBe(preparation.timer.durationSeconds);
      expect(commands?.preparationWarningsAtRemainingSeconds).toEqual([30]);
      const steps = commands!.finalScript!.main;
      const find = (suffix: string) => steps.find((step) => step.id.endsWith('.preparation-' + suffix));
      const offset = (offsetSeconds: number) => ({ mode: 'SCHEDULED_START_OFFSET', offsetSeconds });
      expect(find('start')).toMatchObject({
        timing: offset(-365),
        effect: { type: 'OPEN_FIRING', purpose: 'SIGHTING', durationSeconds: 300 },
      });
      expect(find('warning')).toMatchObject({ timing: offset(-95), text: '30 SECONDS' });
      expect(find('stop')).toMatchObject({
        timing: offset(-65),
        effect: { type: 'CLOSE_FIRING', purpose: 'SIGHTING' },
      });
    }
  });

  it('retains the identity of both JRSF beam finals', () => {
    expect(JRSF_2026_RULE_PACKS.map(identifyRulePack)).toEqual([
      {
        id: 'JRSF:2026:BR60S_FINAL:FINAL',
        schemaVersion: 1,
        fingerprint: {
          algorithm: 'SHA-256',
          value: '3580d2883e464a0c71b6761d26582dff59d39fb0e987de1164c5ad970eb7925a',
        },
      },
      {
        id: 'JRSF:2026:BP60_FINAL:FINAL',
        schemaVersion: 1,
        fingerprint: {
          algorithm: 'SHA-256',
          value: '5a650823306311f448d147c0bd6bcfe17cf49512f4f5f9eae33606eae8c0975c',
        },
      },
    ]);
  });

  it.each(ISSF_2026_RULE_PACKS.map((pack) => [pack.id, pack] as const))(
    'validates and freezes %s without normalizing or replacing its content',
    (_id, source) => {
      const pack = structuredClone(source);
      const serialized = canonicalJson(pack);

      expect(defineRulePack(pack)).toBe(pack);
      expect(canonicalJson(pack)).toBe(serialized);
      expectDeeplyFrozen(pack);
    },
  );

  it('freezes descendants of an already frozen pack and course', () => {
    const pack = Object.freeze(structuredClone(ISSF_2026_AR60));
    Object.freeze(pack.capabilities.courseOfFire);
    expect(defineRulePack(pack)).toBe(pack);
    expectDeeplyFrozen(pack);
  });

  it('preserves the existing definition import path', () => {
    expect(defineFromLegacyPath).toBe(defineRulePack);
  });

  const invalidPacks: ReadonlyArray<readonly [string, RulePack, string]> = [
    [
      'empty expiry date',
      { ...ISSF_2026_AR60, authority: { ...ISSF_2026_AR60.authority, effectiveUntil: '' } },
      'authority.effectiveUntil must use YYYY-MM-DD',
    ],
    [
      'ambiguous stage references',
      {
        ...ISSF_2026_AR60,
        capabilities: {
          ...ISSF_2026_AR60.capabilities,
          courseOfFire: {
            ...ISSF_2026_AR60.capabilities.courseOfFire,
            stages: ISSF_2026_AR60.capabilities.courseOfFire.stages.map((stage) => ({ ...stage, id: 'MATCH' })),
          },
        },
      },
      'courseOfFire.stages must have unique IDs',
    ],
    [
      'Final recovery policy attached to Qualification',
      {
        ...ISSF_2026_P25,
        capabilities: {
          ...ISSF_2026_P25.capabilities,
          timedTarget: {
            ...ISSF_2026_P25.capabilities.timedTarget!,
            recovery: ISSF_2026_P25_FINAL.capabilities.timedTarget!.recovery,
          },
        },
      },
      'Final timed-target recovery requires a Final Rule Pack',
    ],
    [
      'course totals before command validation',
      {
        ...ISSF_2026_AR60,
        capabilities: {
          ...ISSF_2026_AR60.capabilities,
          ranking: { ...ISSF_2026_AR60.capabilities.ranking, totalShots: 1 },
          commands: { ...ISSF_2026_AR60.capabilities.commands!, preparationAndSightingSeconds: 0 },
        },
      },
      'ranking.totalShots must equal the course of fire total (60)',
    ],
    [
      'missing timing capability referenced by the course',
      { ...ISSF_2026_P25, capabilities: { ...ISSF_2026_P25.capabilities, timedTarget: undefined } },
      'courseOfFire references a missing timedTarget capability',
    ],
    [
      'Final scripts attached to Qualification',
      { ...ISSF_2026_AR60_FINAL, round: 'QUALIFICATION' },
      'commands.finalScript is only valid for Finals',
    ],
    [
      'source scoring incompatible with result projection',
      {
        ...ISSF_2026_AR60,
        capabilities: {
          ...ISSF_2026_AR60.capabilities,
          scoring: { ...ISSF_2026_AR60.capabilities.scoring, mode: 'RING' },
          resultProjection: {
            type: 'HIT_MISS',
            source: 'EFFECTIVE_SCORE_X10',
            displayUnit: 'HITS',
            preserveSourceScore: true,
            hitThresholdX10: 102,
            hitValueX10: 10,
            missValueX10: 0,
            ruleReference: 'test',
          },
        },
      },
      'HIT_MISS result projection requires DECIMAL source scoring',
    ],
  ];

  it.each(invalidPacks)(
    'preserves validation errors for %s without freezing rejected input',
    (_name, source, error) => {
      const pack = structuredClone(source);
      const serialized = canonicalJson(pack);

      expect(() => defineRulePack(pack)).toThrowError(error);
      expect(Object.isFrozen(pack)).toBe(false);
      expect(Object.isFrozen(pack.capabilities.courseOfFire)).toBe(false);
      expect(canonicalJson(pack)).toBe(serialized);
    },
  );
});

function expectDeeplyFrozen(value: unknown): void {
  if (typeof value !== 'object' || value === null) return;
  expect(Object.isFrozen(value)).toBe(true);
  Object.values(value).forEach(expectDeeplyFrozen);
}
