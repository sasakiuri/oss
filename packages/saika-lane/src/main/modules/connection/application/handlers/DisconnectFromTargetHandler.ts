// SPDX-License-Identifier: Apache-2.0
import type { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import type { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { CommandHandler } from '@/main/shared-infra/cqrs';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';
import { USER_DISCONNECT_REASON } from '@/shared/ipc/contracts/connection.contract';

import type { DisconnectFromTargetInput } from '../tokens';

export function createDisconnectFromTargetHandler(
  connectionRepository: IConnectionRepository,
  usbManager: IUSBConnectionManager,
  eventBus: IEventBus,
  onPortClosed: (connectionId: string) => void,
): CommandHandler<DisconnectFromTargetInput> {
  return async (input) => {
    const connection = await connectionRepository.findById(input.connectionId);
    // A historical record may still be marked connected after the port has been replaced.
    if (!connection || connection.id !== input.connectionId || !usbManager.isCurrentConnection(input.connectionId)) {
      throw ErrorCatalog.createError('CONNECTION_NOT_FOUND');
    }

    await usbManager.disconnect();
    onPortClosed(connection.id);

    // A history write can fail after the port has already stopped receiving shots.
    try {
      await connectionRepository.save(connection.disconnect());
    } finally {
      eventBus.emit({
        type: 'ConnectionLost',
        timestamp: Date.now(),
        aggregateId: connection.id,
        reason: USER_DISCONNECT_REASON,
      });
    }
  };
}
