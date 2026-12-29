// SPDX-License-Identifier: Apache-2.0
import type { ScoreSheetDto, ScoreSheetShotDto } from '@/shared/ipc/contracts';

/** The summary uses reported totals. The detail grid also includes series with only shot records. */
export function scoreSheetSeries({ allShots, seriesScores }: ScoreSheetDto) {
  const groups = new Map<number, ScoreSheetShotDto[]>();
  const shotValueCounts = Array<number>(11).fill(0);
  let seriesCount = seriesScores.length;

  for (const shot of allShots) {
    const { seriesNumber, integerValue } = shot;
    seriesCount = Math.max(seriesCount, seriesNumber);
    const group = groups.get(seriesNumber);
    if (group) group.push(shot);
    else groups.set(seriesNumber, [shot]);

    const bucket = 10 - integerValue;
    if (shotValueCounts[bucket] !== undefined) shotValueCounts[bucket]++;
  }

  const series = Array.from({ length: seriesCount }, (_, index) => {
    const shots = groups.get(index + 1) ?? [];
    shots.sort((a, b) => a.shotNumber - b.shotNumber);
    const integerScore = shots.reduce((sum, shot) => sum + shot.integerValue, 0);
    return { shots, integerScore };
  });
  return { series, shotValueCounts };
}
