// SPDX-License-Identifier: MIT
import { type Mock, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  }),
  initializeLogger: vi.fn(),
  resetLogger: vi.fn(),
}));

import {
  createConnectionIpcHandlers,
  type ConnectionIpcHandlersDeps,
} from '@/main/modules/connection/infra/ConnectionIpcHandlers';
import { TargetConnectionSupport } from '@/main/modules/target/domain/TargetConnectionSupport';
import { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import { targetModule } from '@/main/modules/target/target.module';

import { createMockCommandBus, createMockUSBManager } from '../../../../helpers/mockDependencies';

describe('ConnectionIpcHandlers', () => {
  let commandBus: ReturnType<typeof createMockCommandBus>;
  let usbManager: ReturnType<typeof createMockUSBManager>;
  let deps: ConnectionIpcHandlersDeps;

  beforeEach(() => {
    commandBus = createMockCommandBus();
    usbManager = createMockUSBManager();
    const adapterRegistry = new AdapterRegistry();
    targetModule.register({ adapterRegistry });
    deps = { commandBus, usbManager, targetConnectionSupport: new TargetConnectionSupport(adapterRegistry) };
  });

  describe('createConnectionIpcHandlers', () => {
    it('should return an object with all 4 handlers', () => {
      const handlers = createConnectionIpcHandlers(deps);

      expect(handlers).toHaveProperty('connect');
      expect(handlers).toHaveProperty('disconnect');
      expect(handlers).toHaveProperty('listPorts');
      expect(handlers).toHaveProperty('getDevicesByManufacturer');
    });
  });

  describe('connect handler', () => {
    it('should return the connection ID from the ConnectToTarget command', async () => {
      (commandBus.execute as Mock).mockResolvedValue({ connectionId: 'conn-123' });

      const handlers = createConnectionIpcHandlers(deps);
      const result = await handlers.connect({
        portName: '/dev/ttyUSB0',
        manufacturer: 'KOHTO',
      });

      expect(commandBus.execute).toHaveBeenCalledTimes(1);
      expect(result).toEqual({ connectionId: 'conn-123' });
    });

    it('should pass baudRate and deviceId to command', async () => {
      (commandBus.execute as Mock).mockResolvedValue({ connectionId: 'conn-456' });

      const handlers = createConnectionIpcHandlers(deps);
      await handlers.connect({
        portName: 'COM3',
        manufacturer: 'KOHTO',
        baudRate: 19200,
        deviceId: 'MT201',
      });

      expect(commandBus.execute).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'ConnectToTarget' }),
        expect.objectContaining({
          portName: 'COM3',
          baudRate: 19200,
          deviceId: 'MT201',
        }),
      );
    });
  });

  describe('disconnect handler', () => {
    it('should execute DisconnectFromTarget command', async () => {
      (commandBus.execute as Mock).mockResolvedValue(undefined);

      const handlers = createConnectionIpcHandlers(deps);
      await handlers.disconnect({ connectionId: 'conn-123' });

      expect(commandBus.execute).toHaveBeenCalledWith(expect.objectContaining({ name: 'DisconnectFromTarget' }), {
        connectionId: 'conn-123',
      });
    });
  });

  describe('listPorts handler', () => {
    it('should return port list from usbManager', async () => {
      (usbManager.listPorts as Mock).mockResolvedValue([
        {
          path: '/dev/ttyUSB0',
          manufacturer: 'FTDI',
          serialNumber: 'SN001',
          vendorId: '0403',
          productId: '6001',
        },
      ]);

      const handlers = createConnectionIpcHandlers(deps);
      const result = await handlers.listPorts();

      expect(result).toEqual({
        ports: [
          {
            path: '/dev/ttyUSB0',
            manufacturer: 'FTDI',
            serialNumber: 'SN001',
            vendorId: '0403',
            productId: '6001',
          },
        ],
      });
    });

    it('should return empty array when no ports available', async () => {
      (usbManager.listPorts as Mock).mockResolvedValue([]);

      const handlers = createConnectionIpcHandlers(deps);
      const result = await handlers.listPorts();

      expect(result).toEqual({ ports: [] });
    });

    it('should map only relevant port fields', async () => {
      (usbManager.listPorts as Mock).mockResolvedValue([
        {
          path: 'COM3',
          manufacturer: undefined,
          serialNumber: undefined,
          vendorId: undefined,
          productId: undefined,
        },
      ]);

      const handlers = createConnectionIpcHandlers(deps);
      const result = await handlers.listPorts();

      expect(result).toEqual({
        ports: [
          {
            path: 'COM3',
            manufacturer: undefined,
            serialNumber: undefined,
            vendorId: undefined,
            productId: undefined,
          },
        ],
      });
    });
  });

  describe('getDevicesByManufacturer handler', () => {
    it('keeps device order and returns independent discipline lists', async () => {
      const handlers = createConnectionIpcHandlers(deps);
      const first = await handlers.getDevicesByManufacturer({ manufacturer: 'KOHTO' });
      const next = await handlers.getDevicesByManufacturer({ manufacturer: 'KOHTO' });
      expect(first.devices.map((device) => device.id)).toEqual(['MT201', 'BPT216', 'BPT216_RS232']);
      expect(first.devices[0]!.supportedDisciplines).not.toBe(next.devices[0]!.supportedDisciplines);
      expect(next.devices).toEqual(first.devices);
    });
    it('should return devices for KOHTO manufacturer', async () => {
      const handlers = createConnectionIpcHandlers(deps);
      const result = await handlers.getDevicesByManufacturer({ manufacturer: 'KOHTO' });

      expect(result.devices).toBeInstanceOf(Array);
      expect(result.devices.length).toBeGreaterThan(0);
      expect(result.devices[0]).toHaveProperty('id');
      expect(result.devices[0]).toHaveProperty('manufacturer');
      expect(result.devices[0]).toHaveProperty('displayName');
      expect(result.devices[0]).toHaveProperty('baudRate');
      expect(result.devices[0]).toHaveProperty('supportedDisciplines');
    });

    it('should return devices with correct manufacturer field', async () => {
      const handlers = createConnectionIpcHandlers(deps);
      const result = await handlers.getDevicesByManufacturer({ manufacturer: 'KOHTO' });

      for (const device of result.devices) {
        expect(device.manufacturer).toBe('KOHTO');
      }
    });

    it('should expose separate BPT-216 connection profiles for Beam Pistol', async () => {
      const handlers = createConnectionIpcHandlers(deps);
      const result = (await handlers.getDevicesByManufacturer({ manufacturer: 'KOHTO' })) as {
        devices: Array<{
          id: string;
          manufacturer: string;
          displayName: string;
          baudRate: number;
          supportedDisciplines: string[];
        }>;
      };

      expect(result.devices).toContainEqual({
        id: 'BPT216',
        manufacturer: 'KOHTO',
        displayName: 'Kohto Electronics BPT-216 (BP-217 I/F)',
        baudRate: 115200,
        supportedDisciplines: ['BEAM_PISTOL_10M'],
      });
      expect(result.devices).toContainEqual({
        id: 'BPT216_RS232',
        manufacturer: 'KOHTO',
        displayName: 'Kohto Electronics BPT-216 (RS-232C)',
        baudRate: 9600,
        supportedDisciplines: ['BEAM_PISTOL_10M'],
      });
    });

    it('should expose the RedDot rifle and pistol profiles for DISAG', async () => {
      const handlers = createConnectionIpcHandlers(deps);
      const result = (await handlers.getDevicesByManufacturer({ manufacturer: 'DISAG' })) as {
        devices: Array<{
          id: string;
          manufacturer: string;
          displayName: string;
          baudRate: number;
          supportedDisciplines: string[];
        }>;
      };

      expect(result.devices).toContainEqual({
        id: 'DISAG_KT_RDT_ZIE_1_RIFLE',
        manufacturer: 'DISAG',
        displayName: 'DISAG RedDot Rifle',
        baudRate: 9600,
        supportedDisciplines: ['AIR_RIFLE_10M'],
      });
      expect(result.devices).toContainEqual({
        id: 'DISAG_KT_RDT_ZIE_1_PISTOL',
        manufacturer: 'DISAG',
        displayName: 'DISAG RedDot Pistol',
        baudRate: 9600,
        supportedDisciplines: ['AIR_PISTOL_10M'],
      });
      expect(result.devices.map((device) => device.id)).toEqual([
        'DISAG_KT_RDT_ZIE_1_RIFLE',
        'DISAG_KT_RDT_ZIE_1_PISTOL',
      ]);
    });

    it.each(['SIUS', 'MEYTON', 'CUSTOM'] as const)(
      'omits unavailable %s devices from the connection choices',
      async (manufacturer) => {
        expect(await createConnectionIpcHandlers(deps).getDevicesByManufacturer({ manufacturer })).toEqual({
          devices: [],
        });
      },
    );

    it('should throw on invalid manufacturer', async () => {
      const handlers = createConnectionIpcHandlers(deps);

      await expect(handlers.getDevicesByManufacturer({ manufacturer: 'INVALID' as 'KOHTO' })).rejects.toThrow();
    });

    it('should return supportedDisciplines as string arrays', async () => {
      const handlers = createConnectionIpcHandlers(deps);
      const result = await handlers.getDevicesByManufacturer({ manufacturer: 'KOHTO' });

      for (const device of result.devices) {
        expect(device.supportedDisciplines).toBeInstanceOf(Array);
        for (const discipline of device.supportedDisciplines) {
          expect(typeof discipline).toBe('string');
        }
      }
    });
  });
});
