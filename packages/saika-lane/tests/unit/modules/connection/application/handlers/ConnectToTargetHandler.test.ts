// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { ConnectToTargetInput, ConnectToTargetResult } from '@/main/modules/connection';
import { createConnectToTargetHandler } from '@/main/modules/connection/application/handlers/ConnectToTargetHandler';
import { Connection } from '@/main/modules/connection/domain/Connection';
import { IConnectionRepository } from '@/main/modules/connection/domain/IConnectionRepository';
import { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import { Mode } from '@/main/modules/session/domain/Mode';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import type { CommandHandler } from '@/main/shared-infra/cqrs';
import type { IEventBus } from '@/main/shared-infra/events/TypedEventBus';

import {
  createMockConnectionRepository,
  createMockEventBus,
  createMockUSBManager,
} from '../../../../../helpers/mockDependencies';

describe('createConnectToTargetHandler', () => {
  let handler: CommandHandler<ConnectToTargetInput, ConnectToTargetResult>;
  let mockConnectionRepository: IConnectionRepository;
  let mockEventBus: IEventBus;
  let mockUSBManager: IUSBConnectionManager;
  let testConnection: Connection;

  beforeEach(() => {
    mockConnectionRepository = createMockConnectionRepository('unconfigured');
    mockEventBus = createMockEventBus();
    mockUSBManager = createMockUSBManager('unconfigured');

    // Create test connection
    testConnection = Connection.create({
      manufacturer: TargetManufacturer.sius(),
      portPath: 'COM3',
      baudRate: 9600,
    }).connect();

    // Create handler
    handler = createConnectToTargetHandler(mockConnectionRepository, mockUSBManager, mockEventBus, () =>
      Mode.sighting(),
    );
  });

  describe('Success cases', () => {
    it('should connect using USB connection manager and create a Connection entity', async () => {
      // Arrange
      const manufacturer = TargetManufacturer.sius();
      const portName = 'COM3';
      const baudRate = 9600;

      vi.mocked(mockUSBManager.connect).mockResolvedValue(testConnection);

      // Act
      await handler({ portName, manufacturer, baudRate });

      // Assert
      expect(mockUSBManager.connect).toHaveBeenCalledWith({
        portName,
        manufacturer,
        baudRate,
        deviceId: undefined,
      });
      expect(mockConnectionRepository.save).toHaveBeenCalledTimes(1);
      const savedConnection = vi.mocked(mockConnectionRepository.save).mock.calls[0]![0];
      expect(savedConnection).toBeInstanceOf(Connection);
    });

    it('should return the ID of the established connection', async () => {
      vi.mocked(mockUSBManager.connect).mockResolvedValue(testConnection);

      const result = await handler({ portName: 'COM3', manufacturer: TargetManufacturer.sius(), baudRate: 9600 });

      expect(result).toEqual({ connectionId: testConnection.id });
    });

    it('should emit a ConnectionEstablished event', async () => {
      // Arrange
      const manufacturer = TargetManufacturer.sius();
      const portName = 'COM3';
      const baudRate = 9600;

      vi.mocked(mockUSBManager.connect).mockResolvedValue(testConnection);

      // Act
      await handler({ portName, manufacturer, baudRate });

      // Assert
      expect(mockEventBus.emit).toHaveBeenCalledTimes(1);
      expect(mockEventBus.emit).toHaveBeenCalledWith(
        expect.objectContaining({
          type: 'ConnectionEstablished',
          manufacturer,
          portPath: portName,
        }),
      );
    });

    it('should synchronize the target with the current match mode after connecting', async () => {
      vi.mocked(mockUSBManager.connect).mockResolvedValue(testConnection);
      const matchMode = Mode.match();
      handler = createConnectToTargetHandler(mockConnectionRepository, mockUSBManager, mockEventBus, () => matchMode);

      await handler({
        portName: 'COM3',
        manufacturer: TargetManufacturer.sius(),
        baudRate: 9600,
      });

      expect(mockUSBManager.sendMode).toHaveBeenCalledWith(matchMode);
    });

    it('should connect without specifying a baud rate', async () => {
      // Arrange
      const manufacturer = TargetManufacturer.sius();
      const portName = 'COM3';

      vi.mocked(mockUSBManager.connect).mockResolvedValue(testConnection);

      // Act
      await handler({ portName, manufacturer });

      // Assert
      expect(mockUSBManager.connect).toHaveBeenCalledWith({
        portName,
        manufacturer,
        baudRate: undefined,
        deviceId: undefined,
      });
    });
  });

  describe('Error cases', () => {
    it.each(['connect', 'sendMode', 'save'] as const)(
      'does not announce a port replaced while awaiting %s',
      async (step) => {
        let current = true;
        vi.mocked(mockUSBManager.isCurrentConnection).mockImplementation(
          (id, options) => id === testConnection.id && (current || !options?.requireConnected),
        );
        vi.mocked(mockUSBManager.connect).mockImplementation(async () => {
          if (step === 'connect') current = false;
          return testConnection;
        });
        vi.mocked(mockUSBManager.sendMode).mockImplementation(async () => {
          if (step === 'sendMode') current = false;
        });
        vi.mocked(mockConnectionRepository.save).mockImplementation(async () => {
          if (step === 'save') current = false;
        });

        await expect(handler({ portName: 'COM3', manufacturer: TargetManufacturer.sius() })).rejects.toThrow(
          'Failed to connect to target',
        );
        expect(mockUSBManager.sendMode).toHaveBeenCalledTimes(step === 'connect' ? 0 : 1);
        expect(mockConnectionRepository.save).toHaveBeenCalledTimes(step === 'save' ? 1 : 0);
        expect(mockEventBus.emit).not.toHaveBeenCalled();
        expect(mockUSBManager.disconnect).not.toHaveBeenCalled();
      },
    );

    it('should throw an error when USB connection fails', async () => {
      // Arrange
      const manufacturer = TargetManufacturer.sius();
      const portName = 'COM3';
      const baudRate = 9600;

      vi.mocked(mockUSBManager.connect).mockRejectedValue(new Error('USB connection failed'));

      // Act & Assert
      await expect(handler({ portName, manufacturer, baudRate })).rejects.toThrow('USB connection failed');
    });

    it.each(['mode', 'storage'] as const)('closes an unregistered port on %s failure', async (step) => {
      const failure = new Error('Connection setup failed');
      vi.mocked(mockUSBManager.connect).mockResolvedValue(testConnection);
      if (step === 'mode') vi.mocked(mockUSBManager.sendMode).mockRejectedValue(failure);
      else vi.mocked(mockConnectionRepository.save).mockRejectedValue(failure);

      await expect(handler({ portName: 'COM3', manufacturer: TargetManufacturer.sius() })).rejects.toBe(failure);
      expect(mockUSBManager.disconnect).toHaveBeenCalledTimes(1);
      expect(mockConnectionRepository.save).toHaveBeenCalledTimes(step === 'storage' ? 1 : 0);
      expect(mockEventBus.emit).not.toHaveBeenCalled();
    });

    it('preserves a replacement or automatic retry when an earlier save fails', async () => {
      const failure = new Error('Repository save failed');
      vi.mocked(mockUSBManager.connect).mockResolvedValue(testConnection);
      vi.mocked(mockConnectionRepository.save).mockImplementation(async () => {
        vi.mocked(mockUSBManager.isCurrentConnection).mockImplementation((_, options) => !options?.requireConnected);
        throw failure;
      });

      await expect(handler({ portName: 'COM3', manufacturer: TargetManufacturer.sius() })).rejects.toBe(failure);
      expect(mockUSBManager.disconnect).not.toHaveBeenCalled();
      expect(mockEventBus.emit).not.toHaveBeenCalled();
    });

    it('should throw an error when event bus emit fails', async () => {
      // Arrange
      const manufacturer = TargetManufacturer.sius();
      const portName = 'COM3';
      const baudRate = 9600;

      vi.mocked(mockUSBManager.connect).mockResolvedValue(testConnection);
      vi.mocked(mockEventBus.emit).mockImplementation(() => {
        throw new Error('EventBus emit failed');
      });

      // Act & Assert
      await expect(handler({ portName, manufacturer, baudRate })).rejects.toThrow('EventBus emit failed');
    });
  });
});
