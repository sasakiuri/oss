// SPDX-License-Identifier: Apache-2.0
import { shootOffUnitTotalX10 } from '@/shared/finalOperationRules';

import type { ShootOffRoundClosedMetadata } from './FinalOperationEntryMetadata';
import type { FinalOperationShootOffProjection } from './FinalOperationProjector';

type ShootOffRound = Pick<FinalOperationShootOffProjection, 'eligibleLaneIds' | 'shotsPerLane' | 'units' | 'shots'>;

/** Score the whole round before recording an elimination or carrying tied units to another round. */
export function resolveShootOffRound({
  eligibleLaneIds,
  shotsPerLane,
  units,
  shots,
}: ShootOffRound): ShootOffRoundClosedMetadata {
  const counts = new Map<string, number>();
  for (const { laneId } of shots) counts.set(laneId, (counts.get(laneId) ?? 0) + 1);
  const missingLaneIds = eligibleLaneIds.filter((laneId) => (counts.get(laneId) ?? 0) < shotsPerLane);
  if (missingLaneIds.length > 0) {
    throw new Error(
      `Shoot-off requires ${shotsPerLane} shot(s) per Lane; incomplete Lane(s): ${missingLaneIds.join(', ')}`,
    );
  }

  const unitScores = units.map((unit) => ({
    unitId: unit.unitId,
    label: unit.label,
    laneIds: [...unit.laneIds],
    scoreX10: shootOffUnitTotalX10(unit, shots),
  }));
  const minimumScoreX10 = Math.min(...unitScores.map((unit) => unit.scoreX10));
  const lowest = unitScores.filter((unit) => unit.scoreX10 === minimumScoreX10);
  const eliminated = lowest.length === 1 ? lowest[0]! : null;
  const eliminatedLaneIds = eliminated ? [...eliminated.laneIds] : [];
  return {
    minimumScoreX10,
    eliminatedUnitId: eliminated?.unitId ?? null,
    eliminatedUnitLabel: eliminated?.label ?? null,
    eliminatedLaneIds,
    eliminatedLaneId: eliminatedLaneIds.length === 1 ? eliminatedLaneIds[0]! : null,
    remainingTiedUnitIds: eliminated ? [] : lowest.map((unit) => unit.unitId),
    remainingTiedLaneIds: eliminated ? [] : lowest.flatMap((unit) => unit.laneIds),
    unitScores,
    shotsPerLane,
    shots: shots.map(({ laneId, shotId, scoreX10, sourceScoreX10 }) => ({ laneId, shotId, scoreX10, sourceScoreX10 })),
  };
}
