// SPDX-License-Identifier: Apache-2.0
import type { VistaParticipant } from '@sasakiuri/saika-protocol/Vista';

import { competitionSeriesTotals, type PlacedScore } from '@/shared/scoring/competitionSeriesTotals';

import type { VistaSessionHistory } from './LaneVistaHistory';

type DisplayedShots = Pick<VistaParticipant, 'shots' | 'total' | 'shotCount' | 'series' | 'historyComplete'>;

/** All shots share a sequence across sessions. Only match shots contribute to the match totals. */
export function projectLaneVistaShots(
  history: readonly VistaSessionHistory[],
  completeSessions: boolean,
): DisplayedShots {
  const shots: VistaParticipant['shots'] = [];
  const placed: PlacedScore[] = [];
  let matchTotalX10 = 0;
  let shotCount = 0;
  let historyComplete = completeSessions;
  for (const { session, shotContexts, shootOffSeries } of history) {
    for (const shot of session.allShots) {
      const mode = shootOffSeries.has(shot.id) ? 'shoot-off' : shot.mode.isMatch() ? 'match' : 'sighting';
      const context = shotContexts.get(shot.id);
      // A missed shot must not shift later series. Use the recorded position even across stage changes.
      const stage = context?.stage ?? null;
      const series = context ? (shootOffSeries.get(shot.id) ?? context.series) : null;
      const scoreX10 = shot.score.value;
      shots.push({
        id: shot.id,
        sequence: shots.length + 1,
        x: shot.impactPoint?.x ?? null,
        y: shot.impactPoint?.y ?? null,
        mode,
        stage,
        series,
        recorded: mode !== 'sighting',
        corrected: false,
        score: scoreX10 / 10,
      });
      const positioned = stage !== null && series !== null;
      if (!positioned) historyComplete = false;
      if (mode !== 'match') continue;
      shotCount++;
      matchTotalX10 += scoreX10;
      if (positioned) placed.push({ score: scoreX10, stageIndex: stage, seriesIndex: series });
    }
  }
  // Add integer tenths before converting. One unplaced match shot makes every series total uncertain.
  const allPlaced = placed.length === shotCount;
  const series = competitionSeriesTotals(placed).map(({ stageIndex: stage, seriesIndex: index, total }) => ({
    stage,
    index,
    total: allPlaced ? total / 10 : null,
  }));
  return { shots, total: matchTotalX10 / 10, shotCount, series, historyComplete };
}
