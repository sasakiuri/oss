import { describe, expect, it, vi } from 'vitest';

import { EventId, ParticipantId, type ParticipantEntryStatus } from '@/main/modules/championship';
import { ProjectedQualificationResult } from '@/main/modules/results/domain/ProjectedQualificationResult';
import { QualificationRankingService } from '@/main/modules/results/domain/QualificationRankingService';
import { Result } from '@/main/modules/results/domain/Result';
import { ResultId } from '@/main/modules/results/domain/ResultId';
import { ScoringDecisionProjector } from '@/main/modules/scoring-decisions';
import { IssfStandardStrategy } from '@/shared/competitionTypes';

const format = { totalShots: 60, totalSeries: 6, tieBreakPolicy: 'ISSF_FULL_RING' as const };
function projected(
  name: string,
  lastSeries: number,
  innerTenCount: number | null,
  entryStatus: ParticipantEntryStatus = 'COMPETING',
  firstSeriesDrop = 0,
) {
  const series = [190 - lastSeries - firstSeriesDrop, 100, 100, 100, 100, lastSeries];
  const shots = series.flatMap((score) => Array.from({ length: 10 }, (_, index) => (index < score - 90 ? 10 : 9)));
  let remaining = innerTenCount ?? 0;
  const evidence = shots.map((ringScore, index) => ({
    ringScore,
    decimalScore: ringScore,
    innerTen: innerTenCount === null ? null : ringScore === 10 && remaining-- > 0,
    shotId: String(index),
    seriesIndex: Math.floor(index / 10),
  }));
  const source = Result.create({
    id: ResultId.create(crypto.randomUUID()),
    eventId: EventId.create(crypto.randomUUID()),
    participantId: ParticipantId.create(crypto.randomUUID()),
    playerName: name,
    affiliation: 'Team',
    totalScore: 590 - firstSeriesDrop,
    seriesScores: series,
    shots,
    relayNumber: 1,
    status: 'confirmed',
    format,
    sourceCompetitionId: null,
    familyName: name,
    sourceLaneId: null,
    rankingShots: evidence,
  });
  return new ProjectedQualificationResult(
    source,
    new ScoringDecisionProjector().project(
      {
        totalScoreX10: (590 - firstSeriesDrop) * 10,
        seriesScoresX10: series.map((score) => score * 10),
        shotsX10: shots.map((score) => score * 10),
        shotsPerSeries: 10,
      },
      [],
    ),
    new IssfStandardStrategy(),
    format,
    entryStatus,
    evidence,
  );
}

describe('QualificationRankingService', () => {
  it('does not let an unranked entry change tie evidence or rank offsets for competing athletes', () => {
    const ranked = new QualificationRankingService().calculateRankings([
      projected('Adams', 90, 20),
      projected('Clark', 95, null, 'RPO'),
      projected('Baker', 100, 10),
    ]);
    expect(ranked.map((item) => [item.result.source.playerName, item.rank])).toEqual([
      ['Adams', 1],
      ['Baker', 2],
      ['Clark', 0],
    ]);
    expect(ranked.every((item) => item.issues.length === 0)).toBe(true);
  });

  it('resolves shot evidence once per tied result and reads it afresh on each ranking', () => {
    const a = projected('Adams', 95, 10);
    const b = projected('Baker', 95, 10);
    const c = projected('Clark', 100, 10);
    const lower = projected('Lower', 90, 10, 'COMPETING', 1);
    const tied = vi.spyOn(a, 'rankingShots', 'get');
    const untied = vi.spyOn(lower, 'rankingShots', 'get');
    const service = new QualificationRankingService();
    for (let run = 1; run <= 2; run++) {
      const ranked = service.calculateRankings([b, lower, c, a]);
      expect(ranked.map(({ result }) => result.source.playerName)).toEqual(['Clark', 'Adams', 'Baker', 'Lower']);
      expect(tied).toHaveBeenCalledTimes(run);
      expect(untied).not.toHaveBeenCalled();
    }
  });

  it('keeps the entire uncertain group provisional in every arrival order', () => {
    const a = projected('Adams', 90, 20);
    const b = projected('Baker', 100, 10);
    const c = projected('Clark', 95, null);
    const service = new QualificationRankingService();
    for (const inputs of [
      [a, b, c],
      [a, c, b],
      [b, a, c],
      [b, c, a],
      [c, a, b],
      [c, b, a],
    ]) {
      const ranked = service.calculateRankings(inputs);
      expect(ranked.map((item) => [item.result.source.playerName, item.rank])).toEqual([
        ['Adams', 1],
        ['Baker', 1],
        ['Clark', 1],
      ]);
      expect(ranked.every((item) => item.issues.length > 0)).toBe(true);
    }
    const reconciled = service.calculateRankings([b, projected('Clark', 95, 15), a]);
    expect(reconciled.map((item) => [item.result.source.playerName, item.rank])).toEqual([
      ['Adams', 1],
      ['Clark', 2],
      ['Baker', 3],
    ]);
    expect(reconciled.every((item) => item.issues.length === 0)).toBe(true);
  });

  it('shares a rank inside a decided group and starts the next score group after all of it', () => {
    const ranked = new QualificationRankingService().calculateRankings([
      projected('Lower', 100, 10, 'COMPETING', 1),
      projected('Baker', 90, 20),
      projected('Clark', 100, 10),
      projected('Adams', 90, 20),
      projected('Uncertain', 95, null, 'COMPETING', 2),
      projected('Provisional', 100, 10, 'COMPETING', 2),
    ]);
    expect(ranked.map((item) => [item.result.source.playerName, item.rank, item.issues.length > 0])).toEqual([
      ['Adams', 1, false],
      ['Baker', 1, false],
      ['Clark', 3, false],
      ['Lower', 4, false],
      ['Provisional', 5, true],
      ['Uncertain', 5, true],
    ]);
  });
});
