// SPDX-License-Identifier: Apache-2.0
import { useState } from 'react';

import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { useLiveSnapshot } from '@/renderer/presentation/hooks/useLiveSnapshot';
import { mqttService } from '@/renderer/services';
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

const EMPTY_SNAPSHOT: MqttControlSnapshotDto = {
  connected: false,
  brokerUrl: null,
  activeCompetitionId: null,
  lanes: [],
  competitions: [],
  lastCommand: null,
};

export function useMqttControlSnapshot() {
  const addNotification = useNotificationStore((state) => state.addNotification);
  const [snapshot, setSnapshot] = useState<MqttControlSnapshotDto>(EMPTY_SNAPSHOT);
  const { refresh } = useLiveSnapshot('mqttControlStateChanged', () => mqttService.getControlState(), {
    apply: setSnapshot,
    onError: (message) => addNotification('error', message),
  });
  return { snapshot, refresh };
}
