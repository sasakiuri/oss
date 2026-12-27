// SPDX-License-Identifier: Apache-2.0
import { indexFirstById } from './VistaResultIndex';
import type { SavedSource } from './VistaSourceModel';

interface Slot {
  readonly shotOffset: number;
  readonly seriesOffset: number;
  readonly shots: number;
}

/** Index each Lane and the scored series once per saved source. Stage and series numbers keep the original Lane indices. */
export function vistaResultLayout(source: SavedSource) {
  const lanes = indexFirstById(source.lanes, (lane) => lane.laneId);
  const positions: { stage: number; series: number }[] = [];
  const series: { stage: number; index: number }[] = [];
  const slots = source.definition!.stages.map((definition, stage) => {
    if (!definition.scored) return [];
    return definition.seriesShots.map((shots, index): Slot => {
      const slot = { shotOffset: positions.length, seriesOffset: series.length, shots };
      series.push({ stage, index });
      for (let i = 0; i < shots; i++) positions.push({ stage, series: index });
      return slot;
    });
  });
  return {
    positions,
    series,
    scoreForLane: (id: string) => lanes.get(id)?.score ?? null,
    slot: (stage: number, index: number) => slots[stage]?.[index] ?? null,
  };
}
