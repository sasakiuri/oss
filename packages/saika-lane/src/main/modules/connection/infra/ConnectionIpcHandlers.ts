// SPDX-License-Identifier: MIT
import type { InferHandlers } from '@sasakiuri/saika-ipc';

import type { IUSBConnectionManager } from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { ITargetConnectionSupport } from '@/main/modules/target/domain/TargetConnectionSupport';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import type { CommandBus } from '@/main/shared-infra/cqrs/CommandBus';
import { connectionContract } from '@/shared/ipc/contracts';
import { DEVICE_DEFINITIONS } from '@/shared/target/targetDevices';

import { ConnectToTargetToken, DisconnectFromTargetToken } from '../application/tokens';

export interface ConnectionIpcHandlersDeps {
  commandBus: CommandBus;
  usbManager: IUSBConnectionManager;
  targetConnectionSupport: ITargetConnectionSupport;
}

export function createConnectionIpcHandlers(deps: ConnectionIpcHandlersDeps): InferHandlers<typeof connectionContract> {
  const { commandBus, usbManager, targetConnectionSupport } = deps;

  return {
    connect: (input) =>
      commandBus.execute(ConnectToTargetToken, {
        portName: input.portName,
        manufacturer: TargetManufacturer.fromValue(input.manufacturer),
        baudRate: input.baudRate,
        deviceId: input.deviceId,
      }),

    disconnect: async (input) => {
      await commandBus.execute(DisconnectFromTargetToken, {
        connectionId: input.connectionId,
      });
    },

    listPorts: async () => {
      const ports = await usbManager.listPorts();

      return {
        ports: ports.map((port) => ({
          path: port.path,
          manufacturer: port.manufacturer,
          serialNumber: port.serialNumber,
          vendorId: port.vendorId,
          productId: port.productId,
        })),
      };
    },

    getDevicesByManufacturer: async (input) => {
      const manufacturer = TargetManufacturer.fromValue(input.manufacturer);
      const devices = DEVICE_DEFINITIONS.filter(
        (device) =>
          device.manufacturer === manufacturer.value &&
          targetConnectionSupport.unavailableReason(manufacturer.value, device.id) === null,
      );

      return {
        devices: devices.map((device) => ({
          id: device.id,
          manufacturer: device.manufacturer,
          displayName: device.displayName,
          baudRate: device.serialConfig.baudRate,
          supportedDisciplines: [...device.supportedDisciplines],
        })),
      };
    },
  };
}
