// SPDX-License-Identifier: MIT
import { useCompetitionStateEvents } from './useCompetitionStateEvents';
import { useConnectionEvents } from './useConnectionEvents';
import { useDirectorMembershipEvents } from './useDirectorMembershipEvents';
import { useFinalCueEvents } from './useFinalCueEvents';
import { useLogEvents } from './useLogEvents';
import { useMqttStatusEvents } from './useMqttStatusEvents';
import { useSafetyStopEvents } from './useSafetyStopEvents';
import { useSessionEvents } from './useSessionEvents';
import { useShotEvents } from './useShotEvents';
import { useShotHistoryEvents } from './useShotHistoryEvents';
import { useTimerEvents } from './useTimerEvents';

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
  useCompetitionStateEvents();
  useTimerEvents();
  useLogEvents();
  useMqttStatusEvents();
}
