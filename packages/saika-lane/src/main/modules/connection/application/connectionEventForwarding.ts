// SPDX-License-Identifier: Apache-2.0
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';
import type { ConnectionStatusChangedEventPayload } from '@/shared/ipc/contracts';

/** Target connection changes and nullified shot observations the renderer shows. */
export const connectionEventForwarding: readonly EventForwardingRule[] = [
  {
    eventType: 'PositionExtraNullified',
    event: 'positionExtraNullified',
    extractPayload: (event) => ({
      sessionId: event.aggregateId,
      competitionId: event.competitionId,
      ...(event.resetError ? { resetError: event.resetError } : {}),
    }),
  },
  {
    eventType: 'ConnectionEstablished',
    event: 'connectionStatusChanged',
    extractPayload: (event) => ({
      connectionId: event.aggregateId,
      status: 'connected',
      manufacturer: event.manufacturer.value as ConnectionStatusChangedEventPayload['manufacturer'],
      portPath: event.portPath,
      deviceId: event.deviceId,
    }),
  },
  {
    eventType: 'ConnectionLost',
    event: 'connectionStatusChanged',
    extractPayload: (event) => ({
      connectionId: event.aggregateId,
      status: 'disconnected',
      reason: event.reason,
    }),
  },
];
