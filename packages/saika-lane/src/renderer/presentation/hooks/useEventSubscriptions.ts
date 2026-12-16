// SPDX-License-Identifier: MIT
import { useAthleteTargetEvents } from './useAthleteTargetEvents';
import { useConnectionEvents } from './useConnectionEvents';
import { useDirectorMembershipEvents } from './useDirectorMembershipEvents';
import { useFinalCueEvents } from './useFinalCueEvents';
import { useLogEvents } from './useLogEvents';
import { usePhaseEvents } from './usePhaseEvents';
import { useSafetyStopEvents } from './useSafetyStopEvents';
import { useSessionEvents } from './useSessionEvents';
import { useShotEvents } from './useShotEvents';
import { useShotHistoryEvents } from './useShotHistoryEvents';
import { useTimerEvents } from './useTimerEvents';
import { useUpdateEvents } from './useUpdateEvents';

/**
 * Unified hook that subscribes to all IPC events and reflects them in stores.
 *
 * Call this exactly once at the root of the App component.
 */
export function useEventSubscriptions(): void {
  useDirectorMembershipEvents();
  useSessionEvents();
  useSafetyStopEvents();
  useFinalCueEvents();
  useConnectionEvents();
  useShotEvents();
  useShotHistoryEvents();
  usePhaseEvents();
  useAthleteTargetEvents();
  useTimerEvents();
  useLogEvents();
  useUpdateEvents();
}
