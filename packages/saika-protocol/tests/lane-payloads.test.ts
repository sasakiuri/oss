// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import { StartShootOffCommandSchema } from '../src/commands';
import { LaneScorePayloadSchema } from '../src/LaneScore';
import { HardwareStatePayloadSchema } from '../src/LaneState';
import { CompetitionShotPayloadSchema, RawShotPayloadSchema } from '../src/Shots';
import { TimedTargetStatePayloadSchema, TimedTargetStateSchema } from '../src/TimedTargetState';

describe('HardwareStatePayloadSchema', () => {
  const legacyState = {
    laneId: '11111111-1111-4111-8111-111111111111',
    laneAlias: 'Lane 1',
    connection: { status: 'connected', manufacturer: 'SIUS' },
    appVersion: '0.3.0',
    publishedAt: '2026-09-07T00:00:00.000Z',
  };

  it('keeps accepting Lane versions that do not report target integration', () => {
    expect(HardwareStatePayloadSchema.safeParse(legacyState).success).toBe(true);
  });

  it('accepts exact device identity and explicit timed-target integration limits', () => {
    const parsed = HardwareStatePayloadSchema.parse({
      ...legacyState,
      connection: { ...legacyState.connection, deviceId: 'HS25' },
      capabilities: {
        competitionProtocolVersions: [1],
        rulePacks: [],
        targetIntegration: {
          schemaVersion: 1,
          timedTarget: { actuation: 'NOT_INTEGRATED', feedback: 'NOT_INTEGRATED' },
        },
      },
    });

    expect(parsed.connection.deviceId).toBe('HS25');
    expect(parsed.capabilities?.targetIntegration?.timedTarget).toEqual({
      actuation: 'NOT_INTEGRATED',
      feedback: 'NOT_INTEGRATED',
    });
  });
});

const BASE_SCORE = {
  competitionId: '11111111-1111-4111-8111-111111111111',
  laneId: '22222222-2222-4222-8222-222222222222',
  sessionId: '33333333-3333-4333-8333-333333333333',
  totalScoreX10: 205,
  totalShotCount: 2,
  acc: 'DECIMAL' as const,
  stages: [
    {
      stageIndex: 1,
      stageName: 'Match',
      stageTotalX10: 205,
      series: [
        {
          seriesIndex: 0,
          shots: [105, 100],
          seriesTotalX10: 205,
          isComplete: false,
        },
      ],
    },
  ],
  publishedAt: '2026-08-28T00:00:00.000Z',
};

const HIT_MISS = {
  type: 'HIT_MISS',
  source: 'EFFECTIVE_SCORE_X10',
  hitThresholdX10: 102,
  hitValueX10: 10,
  missValueX10: 0,
  displayUnit: 'HITS',
  preserveSourceScore: true,
  ruleReference: '6.17.5(c)',
} as const;

describe('LaneScorePayloadSchema', () => {
  it('accepts a score whose shot count and aggregate totals agree', () => {
    expect(LaneScorePayloadSchema.safeParse(BASE_SCORE).success).toBe(true);
  });

  it('preserves the originating assignment and nonzero series index on a resumed session', () => {
    const sourceAssignment = {
      participantId: 'athlete-12',
      assignedAt: '2026-08-27T23:00:00.000Z',
      sessionStartedAt: '2026-08-27T23:30:00.000Z',
      registeredSessionId: BASE_SCORE.sessionId,
    };
    const score = { ...structuredClone(BASE_SCORE), sourceAssignment };
    score.stages[0]!.series[0]!.seriesIndex = 2;
    expect(LaneScorePayloadSchema.parse(score)).toEqual(score);
    expect(LaneScorePayloadSchema.parse({ ...score, sourceAssignment: null }).sourceAssignment).toBeNull();
  });

  it('rejects a total score that disagrees with its stages', () => {
    expect(LaneScorePayloadSchema.safeParse({ ...BASE_SCORE, totalScoreX10: 999 }).success).toBe(false);
  });

  it('rejects a series total that disagrees with its shots', () => {
    const score = structuredClone(BASE_SCORE);
    score.stages[0]!.series[0]!.seriesTotalX10 = 204;

    expect(LaneScorePayloadSchema.safeParse(score).success).toBe(false);
  });

  it('rejects a shot count that disagrees with its series', () => {
    expect(LaneScorePayloadSchema.safeParse({ ...BASE_SCORE, totalShotCount: 60 }).success).toBe(false);
  });

  it('rejects shot values outside the physical score range', () => {
    const score = structuredClone(BASE_SCORE);
    score.totalScoreX10 = 210;
    score.stages[0]!.stageTotalX10 = 210;
    score.stages[0]!.series[0]!.shots = [110, 100];
    score.stages[0]!.series[0]!.seriesTotalX10 = 210;

    expect(LaneScorePayloadSchema.safeParse(score).success).toBe(false);
  });

  it('rejects decimal shot values in RING scoring mode', () => {
    expect(LaneScorePayloadSchema.safeParse({ ...BASE_SCORE, acc: 'RING' }).success).toBe(false);
  });

  it('rejects duplicate stage and series indices', () => {
    const duplicateSeries = structuredClone(BASE_SCORE.stages[0]!.series[0]!);
    const duplicateStage = structuredClone(BASE_SCORE.stages[0]!);
    duplicateStage.series.push(duplicateSeries);
    duplicateStage.stageTotalX10 = 410;
    const score = {
      ...BASE_SCORE,
      stages: [duplicateStage, structuredClone(duplicateStage)],
      totalScoreX10: 820,
      totalShotCount: 8,
    };

    expect(LaneScorePayloadSchema.safeParse(score).success).toBe(false);
  });

  it('accepts a HIT/MISS projection only when its decimal source evidence agrees', () => {
    const projected = {
      ...BASE_SCORE,
      totalScoreX10: 10,
      resultProjection: HIT_MISS,
      sourceTotalScoreX10: 205,
      stages: [
        {
          ...BASE_SCORE.stages[0],
          stageTotalX10: 10,
          sourceStageTotalX10: 205,
          series: [
            {
              ...BASE_SCORE.stages[0]!.series[0],
              shots: [10, 0],
              seriesTotalX10: 10,
              sourceShotsX10: [105, 100],
              sourceSeriesTotalX10: 205,
            },
          ],
        },
      ],
    };

    expect(LaneScorePayloadSchema.safeParse(projected).success).toBe(true);
    expect(
      LaneScorePayloadSchema.safeParse({
        ...projected,
        resultProjection: { ...HIT_MISS, hitThresholdX10: 105 },
      }).success,
    ).toBe(true);
    projected.stages[0]!.series[0]!.shots = [0, 10];
    expect(LaneScorePayloadSchema.safeParse(projected).success).toBe(false);
  });

  it.each([{ sourceShotsX10: [105, 100] }, { sourceSeriesTotalX10: 205 }])(
    'excludes partial evidence %j from both source totals and reports it at the series',
    (evidence) => {
      const stage = BASE_SCORE.stages[0]!;
      const series = { ...stage.series[0], ...evidence, shots: [10, 0], seriesTotalX10: 10 };
      const parsed = LaneScorePayloadSchema.safeParse({
        ...BASE_SCORE,
        resultProjection: HIT_MISS,
        totalScoreX10: 10,
        sourceTotalScoreX10: 0,
        stages: [{ ...stage, stageTotalX10: 10, sourceStageTotalX10: 0, series: [series] }],
      });
      expect(parsed.error?.issues).toEqual([
        {
          code: 'custom',
          path: ['stages', 0, 'series', 0],
          message: 'Projected score series must preserve its source shots and total',
        },
      ]);
    },
  );

  it('reports each score discrepancy in wire order and uses declared subtotals at the next level', () => {
    const stage = BASE_SCORE.stages[0]!;
    const series = stage.series[0]!;
    const parsed = LaneScorePayloadSchema.safeParse({
      ...BASE_SCORE,
      acc: 'RING',
      resultProjection: HIT_MISS,
      stages: [
        {
          ...stage,
          series: [
            { ...series, seriesTotalX10: 7 },
            { ...series, shots: [0, 10], seriesTotalX10: 10, sourceShotsX10: [102], sourceSeriesTotalX10: 101 },
          ],
        },
        { ...stage, stageTotalX10: 10, sourceStageTotalX10: 0, series: [] },
      ],
    });
    expect(parsed.error?.issues.map(({ path, message }) => [path.join('.'), message])).toEqual([
      ['stages.0.series.0.seriesTotalX10', 'seriesTotalX10 must equal the shot total 205'],
      ['stages.0.series.0.shots.0', 'RING shot scores must be whole points in x10 representation'],
      ['stages.0.series.0', 'Projected score series must preserve its source shots and total'],
      ['stages.0.series.1.seriesIndex', 'Duplicate seriesIndex 0'],
      ['stages.0.series.1.sourceShotsX10', 'sourceShotsX10 must contain one value for every result shot'],
      ['stages.0.series.1.sourceSeriesTotalX10', 'sourceSeriesTotalX10 must equal the source shot total 102'],
      ['stages.0.series.1.shots.0', 'Projected shot must equal 10 for source score 102'],
      ['stages.0.stageTotalX10', 'stageTotalX10 must equal the series total 17'],
      ['stages.0.sourceStageTotalX10', 'sourceStageTotalX10 must equal the source series total 101'],
      ['stages.1.stageIndex', 'Duplicate stageIndex 1'],
      ['stages.1.stageTotalX10', 'stageTotalX10 must equal the series total 0'],
      ['totalScoreX10', 'totalScoreX10 must equal the stage total 215'],
      ['totalShotCount', 'totalShotCount must equal the recorded shot count 4'],
      ['acc', 'HIT_MISS result projection requires DECIMAL source scoring'],
      ['sourceTotalScoreX10', 'sourceTotalScoreX10 must equal the source stage total 101'],
    ]);
  });

  it('keeps optional source values opaque without a projection', () => {
    const stage = BASE_SCORE.stages[0]!;
    const score = {
      ...BASE_SCORE,
      sourceTotalScoreX10: 7,
      stages: [
        {
          ...stage,
          sourceStageTotalX10: 8,
          series: [{ ...stage.series[0], sourceShotsX10: [100], sourceSeriesTotalX10: 9 }],
        },
      ],
    };
    expect(LaneScorePayloadSchema.parse(score)).toEqual(score);
  });
});

describe('RawShotPayloadSchema', () => {
  const legacyPayload = {
    laneId: '11111111-1111-4111-8111-111111111111',
    shotId: '22222222-2222-4222-8222-222222222222',
    x: 1.2,
    y: -0.4,
    rawScoreX10: 101,
    innerTen: false,
    mode: 'MATCH' as const,
    timestamp: '2026-08-28T00:00:00.000Z',
  };

  it('keeps accepting the legacy effective-score alias', () => {
    expect(RawShotPayloadSchema.safeParse(legacyPayload).success).toBe(true);
  });

  const competitionShot = {
    ...legacyPayload,
    competitionId: legacyPayload.laneId,
    sessionId: legacyPayload.shotId,
    stageIndex: 1,
    seriesIndex: 0,
    shotNumberInSeries: 1,
    scored: true,
    isRecorded: true,
    isReplay: false,
    publishedAt: legacyPayload.timestamp,
  };

  it('requires the legacy score to agree with the effective score on raw and replayed shots', () => {
    const shot = { ...competitionShot, isReplay: true, effectiveScoreX10: 0 };
    for (const schema of [RawShotPayloadSchema, CompetitionShotPayloadSchema]) {
      expect(schema.safeParse(shot).error?.issues[0]?.path).toEqual(['rawScoreX10']);
      expect(schema.safeParse({ ...shot, rawScoreX10: 0 }).success).toBe(true);
    }
  });

  it.each([
    ['MATCH', true, true],
    ['MATCH', false, false],
    ['SIGHTING', true, false],
    ['SIGHTING', false, false],
  ] as const)('validates recorded status in %s mode with scored=%s', (mode, scored, isRecorded) => {
    const shot = { ...competitionShot, mode, scored, isRecorded };
    expect(CompetitionShotPayloadSchema.parse(shot)).toEqual(shot);
    const invalid = CompetitionShotPayloadSchema.safeParse({ ...shot, isRecorded: !isRecorded });
    expect(invalid.error?.issues[0]?.path).toEqual(['isRecorded']);
  });

  it('accepts separately named device, calculated, and effective score evidence', () => {
    const parsed = RawShotPayloadSchema.safeParse({
      ...legacyPayload,
      deviceScoreX10: 99,
      calculatedScoreX10: 102,
      effectiveScoreX10: 101,
      observationId: '33333333-3333-4333-8333-333333333333',
      receivedAt: '2026-08-28T00:00:00.050Z',
    });

    expect(parsed.success).toBe(true);
  });
});

describe('25m Final shoot-off protocol', () => {
  const command = {
    commandId: '11111111-1111-4111-8111-111111111111',
    issuedBy: 'director',
    issuedAt: '2026-09-03T00:00:00.000Z',
    runId: '22222222-2222-4222-8222-222222222222',
    iteration: 1,
    timerStartAt: '2026-09-03T00:00:03.000Z',
    shotsPerLane: 5,
    targetLaneIds: ['33333333-3333-4333-8333-333333333333', '44444444-4444-4444-8444-444444444444'],
  };

  it('accepts timed-target shoot-off commands without a generic duration', () => {
    expect(
      StartShootOffCommandSchema.safeParse({
        ...command,
        timedTarget: { programId: 'RFPM_FINAL_SHOOT_OFF_4', participantExecution: 'SEQUENTIAL' },
      }).success,
    ).toBe(true);
  });

  const armed = {
    schemaVersion: 1,
    laneId: command.targetLaneIds[0],
    sequenceId: command.commandId,
    competitionId: '55555555-5555-4555-8555-555555555555',
    programId: 'RFPM_FINAL_SHOOT_OFF_4',
    programLabel: 'Final four-second shoot-off series',
    purpose: 'SHOOT_OFF',
    stageIndex: 1,
    seriesIndex: 5,
    targetProfileId: 'ISSF_PISTOL_25M_RAPID_FIRE_DECIMAL_2026',
    ruleReference: '6.17.4(i,k)',
    phase: 'ARMED',
    signal: 'RED',
    shotWindowOpen: false,
    exposureIndex: null,
    exposureCount: 1,
    acceptedShotsInExposure: 0,
    loadAt: command.timerStartAt,
    attentionAt: '2026-09-03T00:00:23.000Z',
    completesAt: '2026-09-03T00:00:34.300Z',
    nextLoadAllowedAt: '2026-09-03T00:00:44.300Z',
    nextTransitionAt: command.timerStartAt,
    terminalReason: null,
    enforcementMode: 'REQUIRED',
    publishedAt: command.issuedAt,
  };
  const firing = {
    ...armed,
    phase: 'FIRING',
    signal: 'GREEN',
    shotWindowOpen: true,
    exposureIndex: 0,
    nextTransitionAt: '2026-09-03T00:00:34.000Z',
  };

  it('accepts each projected phase, including red while the recording window is still open', () => {
    for (const state of [
      armed,
      { ...armed, phase: 'LOAD', nextTransitionAt: armed.attentionAt },
      { ...armed, phase: 'ATTENTION', nextTransitionAt: '2026-09-03T00:00:30.000Z' },
      firing,
      { ...firing, phase: 'AFTER_TIME', signal: 'RED', nextTransitionAt: armed.completesAt },
      { ...armed, phase: 'BETWEEN_EXPOSURES', exposureCount: 2, nextTransitionAt: firing.nextTransitionAt },
      { ...armed, phase: 'COMPLETE', nextTransitionAt: null },
      { ...armed, phase: 'CANCELLED', nextTransitionAt: null },
    ]) {
      expect(TimedTargetStatePayloadSchema.parse(state)).toEqual(state);
    }
  });

  it.each([
    [armed, { signal: 'GREEN' }, 'signal'],
    [firing, { signal: 'RED' }, 'signal'],
    [firing, { shotWindowOpen: false }, 'shotWindowOpen'],
    [armed, { shotWindowOpen: true }, 'shotWindowOpen'],
    [firing, { exposureIndex: null }, 'exposureIndex'],
    [firing, { exposureIndex: 1 }, 'exposureIndex'],
    [armed, { exposureIndex: 0 }, 'exposureIndex'],
    [armed, { acceptedShotsInExposure: 1 }, 'acceptedShotsInExposure'],
    [armed, { attentionAt: command.issuedAt }, 'attentionAt'],
    [armed, { attentionAt: armed.completesAt }, 'attentionAt'],
    [firing, { nextTransitionAt: null }, 'nextTransitionAt'],
    [armed, { phase: 'COMPLETE' }, 'nextTransitionAt'],
    [armed, { nextTransitionAt: armed.attentionAt }, 'nextTransitionAt'],
    [armed, { phase: 'LOAD' }, 'nextTransitionAt'],
    [firing, { nextTransitionAt: armed.attentionAt }, 'nextTransitionAt'],
    [firing, { nextTransitionAt: armed.nextLoadAllowedAt }, 'nextTransitionAt'],
  ] as const)('rejects an inconsistent $2 in IPC and MQTT (case %#)', (state, changes, field) => {
    for (const schema of [TimedTargetStateSchema, TimedTargetStatePayloadSchema]) {
      const parsed = schema.safeParse({ ...state, ...changes });
      expect(parsed.error?.issues[0]?.path).toEqual([field]);
    }
  });
});
