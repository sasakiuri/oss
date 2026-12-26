// SPDX-License-Identifier: Apache-2.0
import type {
  DirectorLaneSnapshotDto,
  FinalOperationRunDto,
  FinalOperationShootOffOutcomeDto,
} from '@/shared/ipc/contracts';

import { laneLabelById } from '../shared/lanes/laneLabels';

/** The outcome main recorded when it closed a shoot-off round. */
export type ShootOffOutcome = FinalOperationShootOffOutcomeDto;

/** The outcome of the latest closed shoot-off round, or null when no round was closed or it kept no outcome. */
export function readLatestShootOffOutcome(run: FinalOperationRunDto): ShootOffOutcome | null {
  for (const entry of [...run.entries].reverse()) {
    if (entry.entryType === 'SHOOT_OFF_ROUND_CLOSED') return entry.metadata;
  }
  return null;
}

/** The recorded label of the eliminated unit, else its unit score label, else the Lane label of the id. */
export function shootOffOutcomeUnitLabel(
  outcome: ShootOffOutcome,
  unitId: string,
  lanes: readonly DirectorLaneSnapshotDto[],
): string {
  if (outcome.eliminatedUnitId === unitId && outcome.eliminatedUnitLabel) return outcome.eliminatedUnitLabel;
  const score = outcome.unitScores.find((candidate) => candidate.unitId === unitId);
  if (score) return score.label;
  return laneLabelById(lanes, unitId);
}
