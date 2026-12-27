// SPDX-License-Identifier: Apache-2.0
import type { RuleStage } from './RulePackDefinition';

/** A change of position is part of a MATCH stage, but does not count as a scoring series. */
export function courseTotals(stages: readonly RuleStage[]) {
  let totalShots = 0;
  let totalSeries = 0;
  for (const stage of stages) {
    if (stage.phase !== 'MATCH') continue;
    for (const series of stage.series) {
      totalShots += series.shots;
      if ((series.purpose ?? 'MATCH') === 'MATCH') totalSeries++;
    }
  }
  return { totalShots, totalSeries };
}
