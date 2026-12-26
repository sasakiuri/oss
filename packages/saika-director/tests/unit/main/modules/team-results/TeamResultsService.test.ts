// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it } from 'vitest';

import type { QualificationResultProjection } from '@/main/modules/results';
import { TeamResultsService } from '@/main/modules/team-results';
import type { FiledTeamComposition, FiledTeamEntry } from '@/main/modules/team-results/application/TeamResultPorts';

interface Pair {
  teamId: string;
  scores?: Record<number, number>;
  missingDecimal?: number;
  missingInner?: number;
  evidenceLength?: number;
  innerTen?: number;
  decisionCount?: number;
}

// Mixed pistol qualification. Vary one athlete's shots by number and keep the partner on nines.
function rank(...pairs: Pair[]) {
  const filed = new Map<string, FiledTeamEntry>();
  const projections: QualificationResultProjection[] = [];
  const recordedAt = '2026-10-25T08:00:00Z';
  const compositions = pairs.map((pair): FiledTeamComposition => {
    const { teamId } = pair;
    const members = (['F', 'M'] as const).map((gender) => {
      const participantId = teamId + '-' + gender;
      const entry = { teamName: teamId, gender, nationCode: 'JPN' };
      filed.set(participantId, { ...entry, teamId, source: 'FIRST_RESULT' });
      const athlete = {
        participantId,
        playerName: participantId,
        familyName: participantId,
        entryStatus: 'COMPETING' as const,
      };
      const input: Pair = gender === 'F' ? pair : { teamId };
      const rankingShots = Array.from({ length: 30 }, (_, index) => {
        const score = input.scores?.[index + 1] ?? 9;
        const decimalScore = input.missingDecimal === index + 1 ? null : score;
        return {
          shotId: participantId + '-' + index,
          seriesIndex: Math.floor(index / 10),
          ringScore: Math.floor(score),
          innerTen: input.missingInner === index + 1 ? null : input.innerTen === index + 1,
          decimalScore,
          decimalScoreSource: decimalScore === null ? null : ('DEVICE' as const),
        };
      });
      const seriesScores = [0, 1, 2].map((series) =>
        rankingShots.filter((shot) => shot.seriesIndex === series).reduce((sum, shot) => sum + shot.ringScore, 0),
      );
      const totalScore = seriesScores.reduce((sum, score) => sum + score, 0);
      const id = 'result-' + participantId;
      projections.push({
        result: {
          ...athlete,
          id,
          rank: 1,
          status: 'confirmed',
          revision: 'a'.repeat(64),
          affiliation: teamId,
          relayNumber: 1,
          seriesScores,
          baseTotalScore: totalScore,
          totalScore,
          scoreAdjustment: 0,
          deductionTotal: 0,
          classificationCode: null,
          decisionCount: input.decisionCount ?? 0,
          remarks: [],
          projectionIssues: [],
          confirmedAt: recordedAt,
          evidenceSummary: {
            expectedShots: 30,
            linkedShots: 30,
            independentDecimalShots: input.missingDecimal ? 29 : 30,
            innerTenClassifiedShots: input.missingInner ? 29 : 30,
            scoreConflicts: 0,
          },
        },
        display: {
          ...athlete,
          resultId: id,
          seriesScores,
          status: 'confirmed',
          rankingShots: rankingShots.slice(0, pair.evidenceLength),
          shots: [],
        },
      });
      return { ...athlete, ...entry };
    });
    return {
      teamId,
      members,
      recordedAt,
      revision: 1,
      source: 'FIRST_TEAM_RESULT',
      sourceResultId: 'result-' + teamId + '-F',
    };
  });
  const service = new TeamResultsService(
    { findByEventId: () => [] },
    { findByEventId: () => filed, compositions: () => compositions },
    { getProjectionsByEvent: () => projections },
    { resolve: () => 'ISSF_FULL_RING' },
  );
  return Object.fromEntries(
    service
      .getQualification('event', 'MIXED_PAIR')
      .map(({ teamId, rank, unresolvedTie }) => [teamId, { rank, unresolvedTie }]),
  );
}

describe('Mixed Team qualification (ISSF 6.18.2.7, 6.15.5)', () => {
  const a = { teamId: 'A', scores: { 30: 9.8 } };
  const c = { teamId: 'C', scores: { 30: 9.1 } };
  const d = { teamId: 'D', scores: { 30: 8 } };
  const tied = { rank: 1, unresolvedTie: true };

  it.each([{ missingDecimal: 30 }, { decisionCount: 1 }])(
    'keeps the whole group unresolved in either entry order when shot countback needs review (%j)',
    (review) => {
      const b = { teamId: 'B', scores: { 30: 9.5 }, ...review };
      const expected = { A: tied, B: tied, C: tied, D: { rank: 4, unresolvedTie: false } };
      expect(rank(a, b, c, d)).toEqual(expected);
      expect(rank(c, a, b, d)).toEqual(expected);
    },
  );

  it('holds a tie if every member of the team has the same truncated evidence', () => {
    const incomplete = { teamId: 'A', scores: { 30: 10 }, evidenceLength: 29 };
    const complete = { teamId: 'B', scores: { 30: 10 }, innerTen: 30 };
    expect(rank(incomplete, complete)).toEqual({ A: tied, B: tied });
    expect(rank({ ...incomplete, evidenceLength: 30 }, complete)).toEqual({
      A: { rank: 2, unresolvedTie: false },
      B: { rank: 1, unresolvedTie: false },
    });
  });

  it('stops at an unknown inner-ten count even when the last series differs', () => {
    const b = { teamId: 'B', scores: { 20: 10, 30: 8 }, missingInner: 20, missingDecimal: 20 };
    expect(rank(a, b)).toEqual({ A: tied, B: tied });
  });

  it('stops at the missing last decimal instead of using an earlier decimal to decide the tie', () => {
    const b = { teamId: 'B', scores: { 29: 9.7 }, missingDecimal: 30 };
    expect(rank(a, b)).toEqual({ A: tied, B: tied });
  });

  it('uses the last series even if later criteria would lack EST evidence', () => {
    const b = { teamId: 'B', scores: { 20: 10, 30: 8 }, missingDecimal: 30 };
    expect(rank(a, b)).toEqual({ A: { rank: 1, unresolvedTie: false }, B: { rank: 2, unresolvedTie: false } });
  });

  it('keeps a fully evidenced tie separate from a better team with the same total', () => {
    expect(rank(a, { ...c, teamId: 'B' }, c, d)).toEqual({
      A: { rank: 1, unresolvedTie: false },
      B: { rank: 2, unresolvedTie: true },
      C: { rank: 2, unresolvedTie: true },
      D: { rank: 4, unresolvedTie: false },
    });
  });
});
