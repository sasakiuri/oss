import {
  ISSF_2026_AR60_FINAL,
  ISSF_2026_P25_FINAL,
  ISSF_2026_R3P_FINAL,
  ISSF_2026_RFPM_FINAL,
} from '@sasakiuri/saika-rules';
import { describe, expect, it } from 'vitest';
import { FinalCheckpointPolicy } from '@/main/modules/final-control';
import { competitionTypeFromRulePack } from '@/shared/competitionTypes';
import type { FinalControlLaneSnapshotDto } from '@/shared/ipc/contracts';

const definition = competitionTypeFromRulePack(ISSF_2026_AR60_FINAL);
const policy = new FinalCheckpointPolicy();

function lanes(
  shotCount: number,
  scores = [1010, 1020, 1030, 1040, 1050, 1060, 1070, 1080],
): FinalControlLaneSnapshotDto[] {
  return scores.map((totalScoreX10, index) => ({
    laneId: `${index + 1}1111111-1111-4111-8111-111111111111`,
    athleteName: `Athlete ${index + 1}`,
    totalShotCount: shotCount,
    totalScoreX10,
    finished: false,
  }));
}

// Keep the overall score at 300.0 while varying the final standing series.
const rifleBreakdown = (last: number) => [
  {
    stageIndex: 1,
    series: [
      { seriesIndex: 0, shotsX10: [200 - last, ...Array(9).fill(100)], seriesTotalX10: 1100 - last },
      { seriesIndex: 1, shotsX10: Array(10).fill(100), seriesTotalX10: 1000 },
    ],
  },
  {
    stageIndex: 2,
    series: [
      { seriesIndex: 0, shotsX10: Array(5).fill(100), seriesTotalX10: 500 },
      { seriesIndex: 1, shotsX10: [100, 100, 100, 100, last], seriesTotalX10: 400 + last },
    ],
  },
];

describe('FinalCheckpointPolicy', () => {
  it.each([
    { pack: ISSF_2026_R3P_FINAL, participantCount: 6, afterShot: 31 },
    { pack: ISSF_2026_P25_FINAL, participantCount: 2, afterShot: 50 },
    { pack: ISSF_2026_RFPM_FINAL, participantCount: 7, afterShot: 15 },
  ])('starts $pack.eventCode at the first rank present in the field', ({ pack, participantCount, afterShot }) => {
    const event = competitionTypeFromRulePack(pack);
    const scores = Array.from({ length: participantCount }, (_, index) => (index + 1) * 10);
    const assess = (shots: number) =>
      policy.assess(event, {
        participantCount,
        lanes: lanes(shots, scores),
        completedRanks: new Set(),
      });
    expect(assess(afterShot - 1)).toMatchObject({ status: 'NOT_DUE', expectedRank: participantCount, afterShot });
    expect(assess(afterShot)).toMatchObject({ status: 'READY', expectedRank: participantCount, afterShot });
    expect(assess(afterShot + 1).status).toBe('INCONSISTENT');
  });

  it('still requires a decision for a missing active finalist within the original field', () => {
    const event = competitionTypeFromRulePack(ISSF_2026_R3P_FINAL);
    const snapshots = lanes(30)
      .slice(0, 7)
      .map((lane, index) => ({ ...lane, finished: index === 0 }));
    expect(policy.assess(event, { participantCount: 7, lanes: snapshots, completedRanks: new Set() })).toMatchObject({
      status: 'INCONSISTENT',
      expectedRank: 7,
    });
  });

  it('waits until shot 12 and identifies the clear rank-eight candidate', () => {
    expect(
      policy.assess(definition, { participantCount: 8, lanes: lanes(11), completedRanks: new Set() }),
    ).toMatchObject({ status: 'NOT_DUE', afterShot: 12, expectedRank: 8 });

    expect(
      policy.assess(definition, { participantCount: 8, lanes: lanes(12), completedRanks: new Set() }),
    ).toMatchObject({
      status: 'READY',
      afterShot: 12,
      expectedRank: 8,
      candidateLaneIds: ['11111111-1111-4111-8111-111111111111'],
    });
  });

  it('requires an explicit tie resolution and advances every two single shots', () => {
    expect(
      policy.assess(definition, {
        participantCount: 8,
        lanes: lanes(12, [1010, 1010, 1030, 1040, 1050, 1060, 1070, 1080]),
        completedRanks: new Set(),
      }),
    ).toMatchObject({
      status: 'TIE',
      candidateLaneIds: expect.arrayContaining([
        '11111111-1111-4111-8111-111111111111',
        '21111111-1111-4111-8111-111111111111',
      ]),
    });

    const snapshots = lanes(16).map((lane, index) => ({ ...lane, finished: index < 2 }));
    expect(
      policy.assess(definition, {
        participantCount: 8,
        lanes: snapshots,
        completedRanks: new Set([8, 7]),
      }),
    ).toMatchObject({ status: 'READY', afterShot: 16, expectedRank: 6 });
  });

  it('does not silently skip a checkpoint', () => {
    expect(
      policy.assess(definition, {
        participantCount: 8,
        lanes: lanes(13),
        completedRanks: new Set(),
      }),
    ).toMatchObject({ status: 'INCONSISTENT', afterShot: 12, expectedRank: 8 });
  });

  it('handles both 50m placings after shot 30 before advancing to shot 31', () => {
    const rifle50m = competitionTypeFromRulePack(ISSF_2026_R3P_FINAL);
    expect(policy.assess(rifle50m, { participantCount: 8, lanes: lanes(30), completedRanks: new Set() })).toMatchObject(
      { status: 'READY', afterShot: 30, expectedRank: 8 },
    );

    const afterEighth = lanes(30).map((lane, index) => ({ ...lane, finished: index === 0 }));
    expect(
      policy.assess(rifle50m, { participantCount: 8, lanes: afterEighth, completedRanks: new Set([8]) }),
    ).toMatchObject({ status: 'READY', afterShot: 30, expectedRank: 7 });

    const afterSeventh = lanes(30).map((lane, index) => ({ ...lane, finished: index < 2 }));
    expect(
      policy.assess(rifle50m, {
        participantCount: 8,
        lanes: afterSeventh,
        completedRanks: new Set([8, 7]),
      }),
    ).toMatchObject({ status: 'NOT_DUE', afterShot: 31, expectedRank: 6 });
  });

  it('orders exactly two tied 50m finalists by the configured standing-series countback', () => {
    const rifle50m = competitionTypeFromRulePack(ISSF_2026_R3P_FINAL);
    const tied = lanes(30, [3000, 3000, 3020, 3030, 3040, 3050, 3060, 3070]).map((lane, index) => ({
      ...lane,
      ...(index < 2 ? { scoreBreakdown: rifleBreakdown(100 + index) } : {}),
    }));

    expect(policy.assess(rifle50m, { participantCount: 8, lanes: tied, completedRanks: new Set() })).toMatchObject({
      status: 'READY',
      expectedRank: 8,
      candidateLaneIds: ['11111111-1111-4111-8111-111111111111'],
      resolutionRequirement: 'COUNTBACK',
      ruleReference: 'ISSF 6.17.3',
    });
  });

  it('withholds a placement when a shot is in a later series despite matching totals', () => {
    const rifle50m = competitionTypeFromRulePack(ISSF_2026_R3P_FINAL);
    const tied = lanes(30, [3000, 3000, 3020, 3030, 3040, 3050, 3060, 3070]);
    const shifted = rifleBreakdown(100);
    const standing = shifted[1]!.series[1]!;
    standing.shotsX10.pop();
    standing.seriesTotalX10 -= 100;
    shifted.push({ stageIndex: 3, series: [{ seriesIndex: 0, shotsX10: [100], seriesTotalX10: 100 }] });
    tied[0]!.scoreBreakdown = shifted;
    tied[1]!.scoreBreakdown = rifleBreakdown(101);
    const assessment = policy.assess(rifle50m, { participantCount: 8, lanes: tied, completedRanks: new Set() });
    expect(assessment).toMatchObject({
      status: 'INCONSISTENT',
      expectedRank: 8,
      candidateLaneIds: [],
      resolutionRequirement: null,
    });
    expect(assessment.guidance).toContain(tied[0]!.laneId);
  });

  it('uses the last prone shot first when both standing series tie, regardless of delivery order', () => {
    const rifle50m = competitionTypeFromRulePack(ISSF_2026_R3P_FINAL);
    const tied = lanes(30, [3000, 3000, 3020, 3030, 3040, 3050, 3060, 3070]);
    const breakdown = rifleBreakdown(100);
    const prone = breakdown[0]!.series[1]!;
    prone.shotsX10[0] = 99;
    prone.shotsX10[9] = 101;
    breakdown[0]!.series.reverse();
    tied[0]!.scoreBreakdown = breakdown.reverse();
    tied[1]!.scoreBreakdown = rifleBreakdown(100);
    expect(policy.assess(rifle50m, { participantCount: 8, lanes: tied, completedRanks: new Set() })).toMatchObject({
      status: 'READY',
      candidateLaneIds: [tied[1]!.laneId],
      resolutionRequirement: 'COUNTBACK',
    });
  });

  it('checks each supplied breakdown before selecting a clear lowest score', () => {
    const rifle50m = competitionTypeFromRulePack(ISSF_2026_R3P_FINAL);
    const finalists = lanes(30, [3000, 3010, 3020, 3030, 3040, 3050, 3060, 3070]);
    const breakdown = rifleBreakdown(100);
    const assess = () => policy.assess(rifle50m, { participantCount: 8, lanes: finalists, completedRanks: new Set() });
    const first = finalists[0]!;
    first.scoreBreakdown = [
      { stageIndex: 3, series: [{ seriesIndex: 0, shotsX10: [], seriesTotalX10: 0 }] },
      ...breakdown,
    ];
    expect(assess().status).toBe('READY');
    first.totalScoreX10--;
    expect(assess().status).toBe('INCONSISTENT');
    first.totalScoreX10++;
    const series = breakdown[0]!.series[0]!;
    series.shotsX10[0]--;
    expect(assess().status).toBe('INCONSISTENT');
    series.shotsX10.splice(0, 2, 110, 90);
    expect(assess().status).toBe('INCONSISTENT');
    series.shotsX10.splice(0, 2, 100, 100);
    series.seriesIndex = 1;
    expect(assess().status).toBe('INCONSISTENT');
    series.seriesIndex = 0;
    first.scoreBreakdown.push({ stageIndex: 3, series: [] });
    expect(assess().status).toBe('INCONSISTENT');
    first.scoreBreakdown = [breakdown[0]!];
    expect(assess().status).toBe('INCONSISTENT');
  });

  it('names the rank of the checkpoint the countback decides', () => {
    const base = competitionTypeFromRulePack(ISSF_2026_R3P_FINAL);
    const [eighth, seventh, ...later] = base.resultFormat.finalCheckpoints!;
    const countbackAtSeventh = {
      ...base,
      resultFormat: {
        ...base.resultFormat,
        finalCheckpoints: [
          { afterMatchShot: eighth!.afterMatchShot, rank: eighth!.rank },
          { ...seventh!, tieResolution: eighth!.tieResolution! },
          ...later,
        ],
      },
    };
    const tied = lanes(30, [2990, 3000, 3000, 3030, 3040, 3050, 3060, 3070]).map((lane, index) => ({
      ...lane,
      finished: index === 0,
      ...(index === 1
        ? { scoreBreakdown: rifleBreakdown(100) }
        : index === 2
          ? { scoreBreakdown: rifleBreakdown(101) }
          : {}),
    }));

    expect(
      policy.assess(countbackAtSeventh, { participantCount: 8, lanes: tied, completedRanks: new Set([8]) }),
    ).toMatchObject({
      status: 'READY',
      expectedRank: 7,
      candidateLaneIds: ['21111111-1111-4111-8111-111111111111'],
      resolutionRequirement: 'COUNTBACK',
      guidance: 'Lane 21111111-1111-4111-8111-111111111111 is rank 7 by the required ISSF countback.',
    });
  });

  it('does not invent a 50m countback when detailed score evidence is missing', () => {
    const rifle50m = competitionTypeFromRulePack(ISSF_2026_R3P_FINAL);
    expect(
      policy.assess(rifle50m, {
        participantCount: 8,
        lanes: lanes(30, [3000, 3000, 3020, 3030, 3040, 3050, 3060, 3070]),
        completedRanks: new Set(),
      }),
    ).toMatchObject({ status: 'INCONSISTENT', expectedRank: 8, resolutionRequirement: null });
  });

  it('resolves Rapid Fire elimination ties by Finals Start Number through fifth place', () => {
    const rapidFire = competitionTypeFromRulePack(ISSF_2026_RFPM_FINAL);
    const tied = lanes(15, [80, 80, 90, 100, 110, 120, 130, 140]).map((lane, index) => ({
      ...lane,
      finalStartNumber: index + 1,
    }));

    expect(policy.assess(rapidFire, { participantCount: 8, lanes: tied, completedRanks: new Set() })).toMatchObject({
      status: 'READY',
      afterShot: 15,
      expectedRank: 8,
      candidateLaneIds: ['21111111-1111-4111-8111-111111111111'],
      resolutionRequirement: 'FINAL_START_NUMBER',
    });
  });

  it('blocks a Rapid Fire Start Number tie-break when required assignment evidence is missing', () => {
    const rapidFire = competitionTypeFromRulePack(ISSF_2026_RFPM_FINAL);

    expect(
      policy.assess(rapidFire, {
        participantCount: 8,
        lanes: lanes(15, [80, 80, 90, 100, 110, 120, 130, 140]),
        completedRanks: new Set(),
      }),
    ).toMatchObject({ status: 'INCONSISTENT', expectedRank: 8 });
  });
});
