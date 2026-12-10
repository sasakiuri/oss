// SPDX-License-Identifier: MIT
import { useEffect } from 'react';

import { useSafetyStopStore } from '@/renderer/presentation/stores/safetyStopStore';
import { mqttService } from '@/renderer/services/mqttService';

/** Restores the durable latch and then follows push updates. */
export function useSafetyStopEvents(): void {
  const setState = useSafetyStopStore((store) => store.setState);

  useEffect(() => {
    let active = true;
    let receivedUpdate = false;
    const unsubscribe = window.electronAPI.on.safetyStopChanged((state) => {
      receivedUpdate = true;
      setState(state);
    });
    void mqttService
      .getSafetyState()
      .then((state) => {
        if (active && !receivedUpdate) setState(state);
      })
      .catch(() => undefined);
    return () => {
      active = false;
      unsubscribe();
    };
  }, [setState]);
}
