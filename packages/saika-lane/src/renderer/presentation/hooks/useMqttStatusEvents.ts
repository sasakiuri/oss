// SPDX-License-Identifier: Apache-2.0
import { useEffect } from 'react';

import { useMqttStore } from '@/renderer/presentation/stores/mqttStore';
import { subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';
import { mqttService } from '@/renderer/services/mqttService';
import { errorMessage } from '@/shared/errors/errorMessage';

/** Follows main's MQTT connection status into the MQTT store for every view; a status event wins over the read. */
export function useMqttStatusEvents(): void {
  useEffect(() => {
    const { applyStatus, revision } = useMqttStore.getState();
    return subscribeThenQuery(window.electronAPI.on.mqttStatusChanged, () => mqttService.getMqttStatus(), {
      onEvent: applyStatus,
      onReply: (status, superseded) => {
        if (!superseded) applyStatus(status);
      },
      onError: (error) => {
        const current = useMqttStore.getState();
        if (current.revision === revision) applyStatus({ status: current.status, error: errorMessage(error) });
      },
    });
  }, []);
}
