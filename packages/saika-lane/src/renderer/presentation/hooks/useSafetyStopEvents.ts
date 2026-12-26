// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import { useSafetyStopStore } from '@/renderer/presentation/stores/safetyStopStore';
import { latestOf, subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';
import { mqttService } from '@/renderer/services/mqttService';

/** Restores the durable latch and then follows push updates; a failed read waits for the next update. */
export function useSafetyStopEvents(): void {
  const setState = useSafetyStopStore((store) => store.setState);

  useEffect(
    () =>
      subscribeThenQuery(
        window.electronAPI.on.safetyStopChanged,
        mqttService.getSafetyState,
        latestOf(setState, () => undefined),
      ),
    [setState],
  );
}
