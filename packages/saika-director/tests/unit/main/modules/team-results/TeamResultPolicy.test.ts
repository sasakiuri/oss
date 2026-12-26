import { describe, expect, it } from 'vitest';

import {
  IssfTeamResultPolicy,
  type TeamResultCandidateInput,
  type TeamResultMemberInput,
  type TeamTieBreakPolicy,
} from '@/main/modules/team-results';

function member(participantId: string, decimalScores: readonly number[], innerTen: boolean): TeamResultMemberInput {
  return {
    participantId,
    teamEntrySource: 'CURRENT_ROSTER',
    sourceResult: null,
    playerName: participantId,
    familyName: participantId,
    nationCode: 'JPN',
    gender: 'M',
    entryStatus: 'COMPETING',
    totalScore: decimalScores.reduce((sum, score) => sum + score, 0),
    seriesScores: [decimalScores.reduce((sum, score) => sum + score, 0)],
    rankingShots: decimalScores.map((decimalScore, index) => ({
      ringScore: Math.floor(decimalScore),
      decimalScore,
      decimalScoreSource: 'DEVICE',
      innerTen,
      shotId: `${participantId}-${index}`,
      seriesIndex: 0,
    })),
    classificationCode: null,
    decisionCount: 0,
  };
}

function team(teamId: string, decimalScores: readonly number[], innerTen: boolean): TeamResultCandidateInput {
  return {
    teamId,
    teamName: teamId,
    members: [1, 2, 3].map((index) => member(`${teamId}-${index}`, decimalScores, innerTen)),
  };
}

function evaluate(
  input: TeamResultCandidateInput,
  tieBreakPolicy: TeamTieBreakPolicy,
): ReturnType<IssfTeamResultPolicy['evaluate']> {
  return new IssfTeamResultPolicy().evaluate(input, 'THREE_MEMBER', tieBreakPolicy);
}

describe('IssfTeamResultPolicy', () => {
  it('withholds the team total when a member or result is missing and includes a recorded zero', () => {
    const members = [member('first', [8], false), member('second', [7], false)];
    const third = member('third', [0], false);
    const evaluateMembers = (roster: TeamResultMemberInput[]) =>
      evaluate({ teamId: 'club', teamName: 'Club', members: roster }, 'ISSF_FULL_RING');

    expect(evaluateMembers(members)).toMatchObject({ eligible: false, totalScore: null });
    expect(evaluateMembers([...members, { ...third, totalScore: null }])).toMatchObject({
      eligible: false,
      totalScore: null,
    });
    expect(evaluateMembers([...members, third])).toMatchObject({ eligible: true, totalScore: 15 });
  });

  it.each(['ISSF_DECIMAL_RIFLE', 'ISSF_FULL_RING'] as const)(
    'ignores addition order in totals, series and individual shots under %s',
    (kind) => {
      const policy = new IssfTeamResultPolicy();
      const entries = [member('a', [9], false), member('b', [9.1], false), member('c', [9.1], false)];
      const input = { teamId: 't', teamName: 'T', members: entries };
      const left = evaluate(input, kind);
      const right = evaluate({ ...input, members: [...entries].reverse() }, kind);
      expect(policy.compare(left, right)).toBe(0);
      expect(policy.compare(right, left)).toBe(0);
      const higher = evaluate({ ...input, members: [member('a', [9.1], false), ...entries.slice(1)] }, kind);
      expect(policy.compare(left, higher)).toBeGreaterThan(0);
    },
  );

  it('counts back ten shots at a time for 25m teams firing five-shot series (ISSF 6.15.1(b), 6.15.5)', () => {
    const policy = new IssfTeamResultPolicy();
    const scored = (id: string, lastTen: number[], lastTwoSeries: number[]) => {
      const input = team(id, [...Array<number>(50).fill(9), ...lastTen], false);
      const members = input.members.map((m) => ({
        ...m,
        seriesScores: [...Array<number>(10).fill(45), ...lastTwoSeries],
        rankingShots: m.rankingShots.map((shot, index) => ({ ...shot, seriesIndex: Math.floor(index / 5) })),
      }));
      return evaluate({ ...input, members }, 'ISSF_FULL_RING');
    };
    // Both teams finish with 90 per member. The last shot separates them.
    const left = scored('left', [8, 9, 9, 9, 9, 10, 9, 9, 9, 9], [44, 46]);
    const right = scored('right', [9, 9, 9, 9, 9, 8, 9, 9, 9, 10], [45, 45]);

    expect(left.tieEvidence.seriesTotals.slice(-2)).toEqual([132, 138]);
    expect(policy.compare(left, right)).toBeGreaterThan(0);
  });

  it('advances to the last shot when equal totals have different binary representations', () => {
    const policy = new IssfTeamResultPolicy();
    const a = team('a', [9.1, 9], false);
    const b = team('b', [9, 9.1], false);
    const totals = [590.1, 600.1, 610.5];
    const scored = (input: TeamResultCandidateInput, scores: number[]) =>
      evaluate(
        {
          ...input,
          members: input.members.map((m, i) => ({ ...m, totalScore: scores[i]!, seriesScores: [scores[i]!] })),
        },
        'ISSF_DECIMAL_RIFLE',
      );
    expect(policy.compare(scored(a, totals), scored(b, [...totals].reverse()))).toBeGreaterThan(0);
  });

  it('skips inner tens and uses reverse decimal shots for decimal rifle teams', () => {
    const policy = new IssfTeamResultPolicy();
    const left = evaluate(team('left', [10.2, 10.0], true), 'ISSF_DECIMAL_RIFLE');
    const right = evaluate(team('right', [10.1, 10.1], false), 'ISSF_DECIMAL_RIFLE');

    expect(left.totalScore).toBeCloseTo(60.6);
    expect(right.totalScore).toBeCloseTo(60.6);
    expect(left.tieEvidence.innerTens).toBeGreaterThan(right.tieEvidence.innerTens ?? 0);
    expect(policy.compare(left, right)).toBeGreaterThan(0);
  });

  it('keeps inner tens ahead of reverse-shot evidence for full-ring teams', () => {
    const policy = new IssfTeamResultPolicy();
    const left = evaluate(team('left', [10.2, 10.0], true), 'ISSF_FULL_RING');
    const right = evaluate(team('right', [10.1, 10.1], false), 'ISSF_FULL_RING');

    expect(policy.compare(left, right)).toBeLessThan(0);
  });

  it('finishes full-ring countback before considering EST decimals (ISSF 6.15.1(c-d), 6.15.5)', () => {
    const policy = new IssfTeamResultPolicy();
    const scored = (id: string, lastThree: number[]) => {
      const input = team(id, [...Array<number>(7).fill(9), ...lastThree], false);
      return evaluate(
        { ...input, members: input.members.map((m) => ({ ...m, seriesScores: [90], totalScore: 90 })) },
        'ISSF_FULL_RING',
      );
    };
    const left = scored('left', [8, 10, 9.2]);
    const right = scored('right', [10, 8, 9.8]);
    const sameRings = scored('same-rings', [8, 10, 9.8]);

    expect(policy.compare(left, right)).toBeLessThan(0);
    expect(policy.compare(right, left)).toBeGreaterThan(0);
    expect(policy.compare(left, sameRings)).toBeGreaterThan(0);
  });

  it('rejects comparison across different event policies', () => {
    const policy = new IssfTeamResultPolicy();
    const fullRing = evaluate(team('left', [10.0], false), 'ISSF_FULL_RING');
    const decimal = evaluate(team('right', [10.0], false), 'ISSF_DECIMAL_RIFLE');

    expect(() => policy.compare(fullRing, decimal)).toThrow(
      'Team results using different tie-break policies cannot be compared',
    );
  });
});
