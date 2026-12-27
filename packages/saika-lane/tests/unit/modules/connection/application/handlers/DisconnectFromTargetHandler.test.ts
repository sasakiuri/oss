// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { DisconnectFromTargetInput } from '@/main/modules/connection';
import { createDisconnectFromTargetHandler } from '@/main/modules/connection/application/handlers/DisconnectFromTargetHandler';
import { Connection } from '@/main/modules/connection/domain/Connection';
import { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import type { CommandHandler } from '@/main/shared-infra/cqrs';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import {
  createMockConnectionRepository,
  createMockEventBus,
  createMockUSBManager,
} from '../../../../../helpers/mockDependencies';

describe('createDisconnectFromTargetHandler', () => {
  let handler: CommandHandler<DisconnectFromTargetInput>;
  let mockConnectionRepository: IConnectionRepository;
  let mockEventBus: IEventBus;
  let mockUSBManager: IUSBConnectionManager;
  let testConnection: Connection;
  const onPortClosed = vi.fn<(connectionId: string) => void>();

  beforeEach(() => {
    onPortClosed.mockClear();
    mockConnectionRepository = createMockConnectionRepository('unconfigured');
    mockEventBus = createMockEventBus();
    mockUSBManager = createMockUSBManager('unconfigured');

    // Create test connection (connected state)
    testConnection = Connection.create({
      manufacturer: TargetManufacturer.sius(),
      portPath: 'COM3',
      baudRate: 9600,
    }).connect();

    // Create handler
    handler = createDisconnectFromTargetHandler(mockConnectionRepository, mockUSBManager, mockEventBus, onPortClosed);
  });

  describe('Success cases', () => {
    it('should retrieve the connection and disconnect using USB connection manager', async () => {
      // Arrange
      vi.mocked(mockConnectionRepository.findById).mockResolvedValue(testConnection);

      // Act
      await handler({ connectionId: testConnection.id });

      // Assert
      expect(mockConnectionRepository.findById).toHaveBeenCalledWith(testConnection.id);
      expect(mockUSBManager.disconnect).toHaveBeenCalledTimes(1);
      expect(onPortClosed).toHaveBeenCalledExactlyOnceWith(testConnection.id);
      expect(onPortClosed).toHaveBeenCalledAfter(vi.mocked(mockUSBManager.disconnect));
      expect(onPortClosed).toHaveBeenCalledBefore(vi.mocked(mockConnectionRepository.save));
      expect(mockConnectionRepository.save).toHaveBeenCalledTimes(1);

      const savedConnection = vi.mocked(mockConnectionRepository.save).mock.calls[0]![0];
      expect(savedConnection.isDisconnected).toBe(true);
    });

    it('should emit a ConnectionLost event', async () => {
      // Arrange
      vi.mocked(mockConnectionRepository.findById).mockResolvedValue(testConnection);

      // Act
      await handler({ connectionId: testConnection.id });

      // Assert
      expect(mockEventBus.emit).toHaveBeenCalledTimes(1);
      expect(mockEventBus.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ConnectionLost',
          aggregateId: testConnection.id,
          reason: 'User requested disconnection',
        }),
      );
    });
  });

  describe('Error cases', () => {
    it('does not close a replacement port when the connection changed during the history lookup', async () => {
      vi.mocked(mockConnectionRepository.findById).mockImplementation(async () => {
        vi.mocked(mockUSBManager.isCurrentConnection).mockReturnValue(false);
        return testConnection;
      });
      await expect(handler({ connectionId: testConnection.id })).rejects.toThrow('Connection not found');
      expect(mockUSBManager.disconnect).not.toHaveBeenCalled();
      expect(onPortClosed).not.toHaveBeenCalled();
      expect(mockConnectionRepository.save).not.toHaveBeenCalled();
      expect(mockEventBus.emit).not.toHaveBeenCalled();
    });

    it('should throw an error when connection is not found', async () => {
      // Arrange
      vi.mocked(mockConnectionRepository.findById).mockResolvedValue(null);

      // Act & Assert
      await expect(handler({ connectionId: 'non-existent-id' })).rejects.toThrow('Connection not found');
    });

    it('should throw an error when USB disconnection fails', async () => {
      // Arrange
      vi.mocked(mockConnectionRepository.findById).mockResolvedValue(testConnection);
      vi.mocked(mockUSBManager.disconnect).mockRejectedValue(new Error('USB disconnection failed'));

      // Act & Assert
      await expect(handler({ connectionId: testConnection.id })).rejects.toThrow('USB disconnection failed');
      expect(onPortClosed).not.toHaveBeenCalled();
      expect(mockEventBus.emit).not.toHaveBeenCalled();
    });

    it('reports a closed port and cancels recovery even if saving the history fails', async () => {
      // Arrange
      vi.mocked(mockConnectionRepository.findById).mockResolvedValue(testConnection);
      vi.mocked(mockConnectionRepository.save).mockRejectedValue(new Error('Repository save failed'));

      // Act & Assert
      await expect(handler({ connectionId: testConnection.id })).rejects.toThrow('Repository save failed');
      expect(mockEventBus.emit).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          type: 'ConnectionLost',
          aggregateId: testConnection.id,
          reason: 'User requested disconnection',
        }),
      );
      expect(onPortClosed).toHaveBeenCalledExactlyOnceWith(testConnection.id);
    });

    it('should throw an error when event bus emit fails', async () => {
      // Arrange
      vi.mocked(mockConnectionRepository.findById).mockResolvedValue(testConnection);
      vi.mocked(mockEventBus.emit).mockImplementation(() => {
        throw new Error('EventBus emit failed');
      });

      // Act & Assert
      await expect(handler({ connectionId: testConnection.id })).rejects.toThrow('EventBus emit failed');
    });
  });
});
