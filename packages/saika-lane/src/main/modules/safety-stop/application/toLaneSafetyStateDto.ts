// SPDX-License-Identifier: Apache-2.0
import type { LaneSafetyStateDto } from '@/shared/ipc/contracts';

import type { ILaneSafetyStopControl } from '../domain/ILaneSafetyStopControl';
import type { LaneSafetyStopState } from '../domain/LaneSafetyStopState';

/** A recorded latch as served over IPC and published over MQTT. */
export type RecordedLaneSafetyStateDto = LaneSafetyStateDto & { readonly status: LaneSafetyStopState['status'] };

/** Maps a recorded latch; no state reads as CLEAR. */
export function toLaneSafetyStateDto(state: LaneSafetyStopState | null): RecordedLaneSafetyStateDto {
  return {
    status: state?.status ?? 'CLEAR',
    safetyStopId: state?.safetyStopId ?? null,
    reason: state?.reason ?? null,
    stoppedBy: state?.stoppedBy ?? null,
    stoppedAt: state?.stoppedAt.toISOString() ?? null,
    timerSnapshot: state?.timerSnapshot
      ? {
          competitionId: state.timerSnapshot.competitionId,
          remainingSeconds: state.timerSnapshot.remainingSeconds,
          totalSeconds: state.timerSnapshot.totalSeconds,
          frozenAt: state.timerSnapshot.frozenAt.toISOString(),
        }
      : null,
    clearedBy: state?.clearedBy ?? null,
    clearanceReason: state?.clearanceReason ?? null,
    clearedAt: state?.clearedAt?.toISOString() ?? null,
  };
}

/** The latch as the Lane reports it: a STOP request that could not be recorded wins over the recorded state. */
export function currentLaneSafetyState(
  control: Pick<ILaneSafetyStopControl, 'getState' | 'unrecordedStop'>,
): LaneSafetyStateDto {
  const requested = control.unrecordedStop;
  if (requested) return { ...toLaneSafetyStateDto(requested), status: 'STOP_REQUEST_UNRECORDED' };
  return toLaneSafetyStateDto(control.getState());
}
