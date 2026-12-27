// SPDX-License-Identifier: Apache-2.0
import type { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import type { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { Mode } from '@/main/modules/session/domain/Mode';
import type { CommandHandler } from '@/main/shared-infra/cqrs';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import type { ConnectToTargetInput, ConnectToTargetResult } from '../tokens';

export function createConnectToTargetHandler(
  connectionRepository: IConnectionRepository,
  usbManager: IUSBConnectionManager,
  eventBus: IEventBus,
  getCurrentMode: () => Mode,
): CommandHandler<ConnectToTargetInput, ConnectToTargetResult> {
  return async (input) => {
    const connection = await usbManager.connect({
      portName: input.portName,
      manufacturer: input.manufacturer,
      baudRate: input.baudRate,
      deviceId: input.deviceId,
    });

    const isCurrentPort = () => usbManager.isCurrentConnection(connection.id, { requireConnected: true });
    const requireCurrentPort = (): void => {
      if (!isCurrentPort()) {
        throw ErrorCatalog.createError('CONNECTION_FAILED', { reason: 'Port closed or replaced during connection' });
      }
    };

    // A replacement or automatic retry can take over at any await, including the mode write.
    requireCurrentPort();
    try {
      await usbManager.sendMode(getCurrentMode());
      requireCurrentPort();
      await connectionRepository.save(connection);
    } catch (error) {
      // The renderer has no ID to stop a port whose setup failed. Do not leave it receiving shots.
      if (isCurrentPort()) await usbManager.disconnect();
      throw error;
    }

    requireCurrentPort();
    eventBus.emit({
      type: 'ConnectionEstablished',
      timestamp: Date.now(),
      aggregateId: connection.id,
      manufacturer: connection.manufacturer,
      portPath: connection.portPath,
      deviceId: connection.deviceId,
    });
    return { connectionId: connection.id };
  };
}
