// SPDX-License-Identifier: Apache-2.0
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

import type { AdvanceSeriesSource } from './progressPlanning';

type Competition = MqttControlSnapshotDto['competitions'][number];

interface RunSelection {
  activeCompetition: Pick<Competition, 'phase' | 'laneIds'> | null;
  pendingJoinLaneIds: readonly string[];
  pendingSightingLaneIds: readonly string[];
  selectedJoinLaneIds: readonly string[];
  selectedJoinedLaneIds: readonly string[];
  selectedLeaveLaneIds: readonly string[];
  advanceSeriesSource: AdvanceSeriesSource | null;
}

/** Derive button labels and availability together so retries use the same pending Lanes as the start guards. */
export function runControlState(
  selection: RunSelection,
  { baseControlsDisabled, setupPending }: { baseControlsDisabled: boolean; setupPending: boolean },
) {
  const { activeCompetition, selectedJoinedLaneIds, selectedLeaveLaneIds, pendingSightingLaneIds } = selection;
  const phase = activeCompetition?.phase;
  const retryCleanup = phase === 'MATCH_COMPLETE';
  const enabled = !baseControlsDisabled && activeCompetition !== null && !retryCleanup;
  const retrySighting = phase === 'SIGHTING' && pendingSightingLaneIds.length > 0;

  return {
    canJoin: enabled && phase === 'NOT_STARTED' && selection.selectedJoinLaneIds.length > 0,
    canLeave:
      enabled && selectedJoinedLaneIds.length > 0 && selectedLeaveLaneIds.length === selectedJoinedLaneIds.length,
    canStartSighting:
      enabled &&
      activeCompetition.laneIds.length > 0 &&
      !setupPending &&
      selection.pendingJoinLaneIds.length === 0 &&
      (phase === 'NOT_STARTED' || retrySighting),
    retrySighting,
    canEndSighting: enabled && phase === 'SIGHTING' && pendingSightingLaneIds.length === 0,
    canStartMatch: enabled && phase === 'SIGHTING_COMPLETE',
    canAdvanceSeries: enabled && phase === 'MATCH' && selection.advanceSeriesSource !== null,
    // Cleanup remains available after the match has closed, even though other controls are locked.
    canFinish: !baseControlsDisabled && activeCompetition !== null,
    retryCleanup,
  };
}
