// SPDX-License-Identifier: Apache-2.0
import { SerialPort } from 'serialport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ConnectionStatus } from '@/main/modules/connection/domain/ConnectionStatus';
import type { USBConnectionConfig } from '@/main/modules/connection/domain/IUSBConnectionManager';
import {
  RED_DOT_ACK,
  RED_DOT_ENQ,
  RED_DOT_PISTOL_TARGET_TYPE,
  RED_DOT_RIFLE_TARGET_TYPE,
  RED_DOT_SET_TARGET_TYPE_COMMAND,
} from '@/main/modules/connection/infra/usb/reddot/RedDotProtocolSession';
import { USBConnectionManager } from '@/main/modules/connection/infra/usb/USBConnectionManager';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { Mode } from '@/main/modules/session/domain/Mode';
import { BPT216Adapter } from '@/main/modules/target/adapters/BPT216Adapter';
import { DisagAdapter } from '@/main/modules/target/adapters/DisagAdapter';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import { AdapterRegistry } from '@/main/modules/target/infra/AdapterRegistry';
import { DataConversionService } from '@/main/modules/target/infra/DataConversionService';
import { targetModule } from '@/main/modules/target/target.module';

import { validRedDotFrame, validRedDotPistolFrame } from '../../../../../helpers/redDotFixtures';

// Mock Electron
vi.mock('electron', () => ({
  app: { isPackaged: false },
}));

// Mock SerialPort instance
let mockPortInstance: any;
const mockPortInstances: any[] = [];
let autoRedDotHandshake = true;

// Mock serialport
vi.mock('serialport', () => {
  const mockSerialPort = vi.fn().mockImplementation(function (options: any) {
    mockPortInstance = {
      _events: {},
      _isOpen: false,
      opening: false,
      closing: false,
      path: options.path,
      baudRate: options.baudRate,
      on: vi.fn(function (this: any, event: string, callback: Function) {
        this._events[event] = callback;
        return this;
      }),
      open: vi.fn(function (this: any, callback?: Function) {
        this.opening = true;
        setTimeout(() => {
          this.opening = false;
          this._isOpen = true;
          if (this._events.open) {
            this._events.open();
          }
          if (callback) callback(null);
        }, 10);
      }),
      close: vi.fn(function (this: any, callback?: Function) {
        this.closing = true;
        setTimeout(() => {
          this.closing = false;
          this._isOpen = false;
          if (callback) callback(null);
        }, 10);
      }),
      set: vi.fn((_options: unknown, callback?: Function) => callback?.(null)),
      write: vi.fn(function (this: any, data: Buffer, callback?: Function) {
        callback?.(null);
        if (autoRedDotHandshake) {
          let response: Buffer | null = null;
          if (data.equals(Buffer.from([0x05]))) {
            response = Buffer.from([0x15]);
          } else if (data.equals(Buffer.from([0x11, 0x00, 0x01]))) {
            response = Buffer.from([0x06]);
          }
          if (response) {
            queueMicrotask(() => this._events.data?.(response));
          }
        }
        return true;
      }),
      drain: vi.fn((callback?: Function) => callback?.(null)),
      removeListener: vi.fn(function (this: any, event: string, callback: Function) {
        if (this._events[event] === callback) {
          delete this._events[event];
        }
        return this;
      }),
      removeAllListeners: vi.fn(function (this: any, event?: string) {
        if (event === undefined) {
          this._events = {};
        } else {
          delete this._events[event];
        }
        return this;
      }),
      get isOpen() {
        return this._isOpen;
      },
      set isOpen(value: boolean) {
        this._isOpen = value;
      },
    };
    mockPortInstances.push(mockPortInstance);
    return mockPortInstance;
  });

  return {
    SerialPort: mockSerialPort,
  };
});

// Mock USBDeviceDetector
vi.mock('@/main/modules/connection/infra/usb/USBDeviceDetector', () => ({
  USBDeviceDetector: vi.fn().mockImplementation(function () {
    return {
      listPorts: vi.fn().mockResolvedValue([
        {
          path: 'COM3',
          manufacturer: 'FTDI',
          serialNumber: 'ABC123',
          vendorId: '0403',
          productId: '6001',
        },
        {
          path: 'COM4',
          manufacturer: 'Prolific',
          serialNumber: 'DEF456',
          vendorId: '067b',
          productId: '2303',
        },
      ]),
    };
  }),
}));

/** Builds the manager as the composition root does, with a real converter. */
function createManager(adapters: AdapterRegistry): USBConnectionManager {
  return new USBConnectionManager({
    adapters,
    dataConverter: new DataConversionService(adapters),
  });
}

// Mock Logger
vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: vi.fn().mockReturnValue({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    isLevelEnabled: vi.fn().mockReturnValue(true),
  }),
}));

describe('USBConnectionManager', () => {
  let manager: USBConnectionManager;

  beforeEach(() => {
    vi.clearAllMocks();
    mockPortInstance = null;
    mockPortInstances.length = 0;
    autoRedDotHandshake = true;
    const adapterRegistry = new AdapterRegistry();
    targetModule.register({ adapterRegistry });
    manager = createManager(adapterRegistry);
    manager.setSessionContextProvider(() => ({
      discipline: Discipline.airRifle10m(),
      mode: Mode.sighting(),
    }));
  });

  afterEach(async () => {
    await manager.disconnect();
  });

  describe('connect()', () => {
    it.each([
      { manufacturer: TargetManufacturer.custom(), deviceId: 'CUSTOM' },
      { manufacturer: TargetManufacturer.custom() },
      { manufacturer: TargetManufacturer.sius(), deviceId: 'HS10' },
      { manufacturer: TargetManufacturer.meyton(), deviceId: 'MEYTON_DEFAULT' },
      { manufacturer: TargetManufacturer.kohto(), deviceId: 'unknown-model' },
      { manufacturer: TargetManufacturer.sius(), deviceId: 'MT201' },
      { manufacturer: TargetManufacturer.sius() },
    ])('rejects an unavailable or mismatched reader before opening the port ($deviceId)', async (device) => {
      await expect(manager.connect({ portName: 'COM3', ...device })).rejects.toThrow();
      expect(SerialPort).not.toHaveBeenCalled();
    });

    it('keeps an active connection intact when a replacement device is unavailable', async () => {
      await manager.connect({ portName: 'COM3', manufacturer: TargetManufacturer.kohto(), deviceId: 'MT201' });
      const port = mockPortInstance;
      await expect(
        manager.connect({ portName: 'COM4', manufacturer: TargetManufacturer.sius(), deviceId: 'HS10' }),
      ).rejects.toThrow();
      await manager.sendMode(Mode.match());
      expect(port.close).not.toHaveBeenCalled();
      expect(port.write).toHaveBeenCalledWith(Buffer.from('R'), expect.any(Function));
      expect(SerialPort).toHaveBeenCalledTimes(1);
    });

    it('should connect successfully', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
        baudRate: 9600,
      };

      const connection = await manager.connect(config);

      expect(connection).toBeDefined();
      expect(connection.portPath).toBe('COM3');
      expect(connection.baudRate).toBe(9600);
      expect(connection.manufacturer.equals(config.manufacturer)).toBe(true);
      expect(connection.isConnected).toBe(true);
      expect(SerialPort).toHaveBeenCalledTimes(1);
    });

    it('should apply default connection settings correctly', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
      };

      await manager.connect(config);

      expect(SerialPort).toHaveBeenCalledWith(
        expect.objectContaining({
          baudRate: 9600,
          dataBits: 8,
          stopBits: 1,
          parity: 'none',
        }),
      );
    });

    it('should apply custom connection settings correctly', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
        baudRate: 115200,
        dataBits: 7,
        stopBits: 2,
        parity: 'even',
      };

      await manager.connect(config);

      expect(SerialPort).toHaveBeenCalledWith(
        expect.objectContaining({
          baudRate: 115200,
          dataBits: 7,
          stopBits: 2,
          parity: 'even',
        }),
      );
    });

    it('preserves the established MT-201 direct stream and S/R mode commands', async () => {
      manager.setSessionContextProvider(() => ({
        discipline: Discipline.beamRifle10m(),
        mode: Mode.sighting(),
      }));
      const sound = vi.fn();
      manager.setOnShotDetected(sound);

      await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
      });

      const shots = vi.fn();
      manager.on('data', shots);
      mockPortInstance._events.data(Buffer.from('R 9.7 0250 FF5F 70\n'));
      await manager.sendMode(Mode.sighting());
      await manager.sendMode(Mode.match());

      expect(sound).toHaveBeenCalledTimes(1);
      expect(shots).toHaveBeenCalledWith(expect.objectContaining({ score: 97, mode: 'MATCH' }));
      expect(mockPortInstance.set).not.toHaveBeenCalled();
      expect(mockPortInstance.write.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        Buffer.from('S'),
        Buffer.from('R'),
      ]);
    });

    it('should initialize the RedDot Rifle profile and never send S/R mode commands', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.disag(),
        deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
        baudRate: 9600,
      };

      await manager.connect(config);
      await manager.sendMode(Mode.sighting());
      await manager.sendMode(Mode.match());

      expect(mockPortInstance.set).toHaveBeenCalledWith({ dtr: false, rts: false }, expect.any(Function));
      expect(mockPortInstance.write).toHaveBeenCalledTimes(3);
      expect(mockPortInstance.write.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        Buffer.from([RED_DOT_ENQ]),
        Buffer.from(RED_DOT_SET_TARGET_TYPE_COMMAND),
        Buffer.from([RED_DOT_RIFLE_TARGET_TYPE]),
      ]);
      const writtenBytes = mockPortInstance.write.mock.calls.flatMap((call: unknown[]) => [...(call[0] as Buffer)]);
      expect(writtenBytes).not.toContain('S'.charCodeAt(0));
      expect(writtenBytes).not.toContain('R'.charCodeAt(0));
    });

    it('should ACK a split RedDot frame and emit one existing shot event without idle sounds', async () => {
      const registry = new AdapterRegistry();
      const disag = new DisagAdapter();
      registry.registerAdapter('DISAG', disag);
      registry.registerDeviceAdapter('DISAG_KT_RDT_ZIE_1_RIFLE', disag);
      manager = createManager(registry);
      manager.setSessionContextProvider(() => ({
        discipline: Discipline.airRifle10m(),
        mode: Mode.sighting(),
      }));
      const sound = vi.fn();
      const data = vi.fn();
      manager.setOnShotDetected(sound);
      manager.on('data', data);
      await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.disag(),
        deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
      });

      mockPortInstance._events.data(Buffer.from([0x15]));
      await flushPromises();
      expect(sound).not.toHaveBeenCalled();

      const frame = validRedDotFrame();
      mockPortInstance._events.data(frame.subarray(0, 20));
      await flushPromises();
      expect(sound).not.toHaveBeenCalled();

      mockPortInstance._events.data(frame.subarray(20));
      await flushPromises();

      expect(mockPortInstance.write.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        Buffer.from([RED_DOT_ENQ]),
        Buffer.from(RED_DOT_SET_TARGET_TYPE_COMMAND),
        Buffer.from([RED_DOT_RIFLE_TARGET_TYPE]),
        Buffer.from([RED_DOT_ACK]),
      ]);
      expect(sound).toHaveBeenCalledTimes(1);
      expect(data).toHaveBeenCalledTimes(1);
      expect(data).toHaveBeenCalledWith(expect.objectContaining({ x: 3, y: 4, score: 90, mode: 'SIGHTING' }));
    });

    it('should use the shared RedDot protocol for the ISSF_AP_10M pistol profile', async () => {
      const registry = new AdapterRegistry();
      const disag = new DisagAdapter();
      registry.registerAdapter('DISAG', disag);
      registry.registerDeviceAdapter('DISAG_KT_RDT_ZIE_1_PISTOL', disag);
      manager = createManager(registry);
      manager.setSessionContextProvider(() => ({
        discipline: Discipline.airPistol10m(),
        mode: Mode.match(),
      }));
      const sound = vi.fn();
      const data = vi.fn();
      manager.setOnShotDetected(sound);
      manager.on('data', data);

      await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.disag(),
        deviceId: 'DISAG_KT_RDT_ZIE_1_PISTOL',
      });

      mockPortInstance._events.data(validRedDotPistolFrame());
      await flushPromises();

      expect(mockPortInstance.write.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        Buffer.from([RED_DOT_ENQ]),
        Buffer.from(RED_DOT_SET_TARGET_TYPE_COMMAND),
        Buffer.from([RED_DOT_PISTOL_TARGET_TYPE]),
        Buffer.from([RED_DOT_ACK]),
      ]);
      expect(sound).toHaveBeenCalledTimes(1);
      expect(data).toHaveBeenCalledWith(expect.objectContaining({ x: 3, y: 4, score: 103, mode: 'MATCH' }));
    });

    it('should emit only terminal BPT-216 shots and keep S/R mode commands', async () => {
      const registry = new AdapterRegistry();
      registry.registerDeviceAdapter('BPT216', new BPT216Adapter());
      manager = createManager(registry);
      manager.setSessionContextProvider(() => ({
        discipline: Discipline.beamPistol10m(),
        mode: Mode.match(),
      }));
      const sound = vi.fn();
      const data = vi.fn();
      manager.setOnShotDetected(sound);
      manager.on('data', data);

      await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'BPT216',
        baudRate: 115200,
      });

      mockPortInstance._events.data(Buffer.from('0.0,0,0,0,0,R\r\n0.0,10,20,0,0,B\n10.90,123'));
      expect(sound).not.toHaveBeenCalled();
      expect(data).not.toHaveBeenCalled();
      mockPortInstance._events.data(Buffer.from(',-456,0,0,T\r\n'));

      expect(sound).toHaveBeenCalledTimes(1);
      expect(data).toHaveBeenCalledWith(expect.objectContaining({ x: 1.23, y: -4.56, score: 109, mode: 'MATCH' }));

      await manager.sendMode(Mode.sighting());
      await manager.sendMode(Mode.match());
      expect(mockPortInstance.write.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        Buffer.from('S'),
        Buffer.from('R'),
      ]);
    });

    it('should isolate BPT-216 RS-232C pistol frames at 9600 bps', async () => {
      const registry = new AdapterRegistry();
      registry.registerDeviceAdapter('BPT216_RS232', new BPT216Adapter());
      manager = createManager(registry);
      manager.setSessionContextProvider(() => ({
        discipline: Discipline.beamPistol10m(),
        mode: Mode.sighting(),
      }));
      const sound = vi.fn();
      const data = vi.fn();
      manager.setOnShotDetected(sound);
      manager.on('data', data);

      await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'BPT216_RS232',
        baudRate: 9600,
      });

      expect(SerialPort).toHaveBeenCalledWith(expect.objectContaining({ baudRate: 9600 }));
      mockPortInstance._events.data(Buffer.from('R 9.2 00C3 FCF8 3F\r\nP 6.9 FAC3'));
      expect(sound).not.toHaveBeenCalled();
      expect(data).not.toHaveBeenCalled();
      mockPortInstance._events.data(Buffer.from(' F474 4F \n\r'));

      expect(sound).toHaveBeenCalledTimes(1);
      expect(data).toHaveBeenCalledTimes(1);
      expect(data).toHaveBeenCalledWith(expect.objectContaining({ x: -13.41, y: -29.56, score: 69, mode: 'SIGHTING' }));
    });

    it('should reject BPT-216 outside BEAM_PISTOL_10M before opening a port', async () => {
      await expect(
        manager.connect({
          portName: 'COM3',
          manufacturer: TargetManufacturer.kohto(),
          deviceId: 'BPT216',
          baudRate: 115200,
        }),
      ).rejects.toMatchObject({
        code: 'INCOMPATIBLE_TARGET_DISCIPLINE',
        metadata: { requiredDiscipline: 'BEAM_PISTOL_10M' },
      });

      expect(SerialPort).not.toHaveBeenCalled();
    });

    it('should reject a BPT-216 device ID with a non-KOHTO manufacturer', async () => {
      manager.setSessionContextProvider(() => ({
        discipline: Discipline.beamPistol10m(),
        mode: Mode.sighting(),
      }));

      await expect(
        manager.connect({
          portName: 'COM3',
          manufacturer: TargetManufacturer.custom(),
          deviceId: 'BPT216',
        }),
      ).rejects.toMatchObject({ code: 'INVALID_TARGET' });

      expect(SerialPort).not.toHaveBeenCalled();
    });

    it.each([
      [TargetManufacturer.disag(), undefined],
      [TargetManufacturer.disag(), 'DISAG_DEFAULT'],
      [TargetManufacturer.custom(), 'DISAG_KT_RDT_ZIE_1_RIFLE'],
      [TargetManufacturer.custom(), 'DISAG_KT_RDT_ZIE_1_PISTOL'],
    ])('should reject mismatched RedDot identity before opening a port', async (manufacturer, deviceId) => {
      await expect(
        manager.connect({
          portName: 'COM3',
          manufacturer,
          ...(deviceId === undefined ? {} : { deviceId }),
        }),
      ).rejects.toThrow();

      expect(SerialPort).not.toHaveBeenCalled();
    });

    it('should reject RedDot before opening when the active session uses another discipline', async () => {
      manager.setSessionContextProvider(() => ({
        discipline: Discipline.beamRifle10m(),
        mode: Mode.sighting(),
      }));

      await expect(
        manager.connect({
          portName: 'COM3',
          manufacturer: TargetManufacturer.disag(),
          deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
        }),
      ).rejects.toMatchObject({ code: 'INCOMPATIBLE_TARGET_DISCIPLINE' });

      expect(SerialPort).not.toHaveBeenCalled();
    });

    it('should reject the RedDot pistol profile outside AIR_PISTOL_10M', async () => {
      await expect(
        manager.connect({
          portName: 'COM3',
          manufacturer: TargetManufacturer.disag(),
          deviceId: 'DISAG_KT_RDT_ZIE_1_PISTOL',
        }),
      ).rejects.toMatchObject({
        code: 'INCOMPATIBLE_TARGET_DISCIPLINE',
        metadata: { requiredDiscipline: 'AIR_PISTOL_10M' },
      });

      expect(SerialPort).not.toHaveBeenCalled();
    });
  });

  describe('disconnect()', () => {
    it('retires the previous connection ID before opening the replacement port', async () => {
      const config = { portName: 'COM3', manufacturer: TargetManufacturer.kohto(), deviceId: 'MT201' };
      const first = await manager.connect(config);
      expect(manager.isCurrentConnection(first.id)).toBe(true);
      const replacement = manager.connect({ ...config, portName: 'COM4' });
      expect(manager.isCurrentConnection(first.id)).toBe(false);
      const second = await replacement;
      expect(manager.isCurrentConnection(second.id)).toBe(true);
      expect(manager.isCurrentConnection(first.id)).toBe(false);
      await manager.disconnect();
      expect(manager.isCurrentConnection(second.id)).toBe(false);
    });

    it('should disconnect successfully', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
      };

      await manager.connect(config);
      await manager.disconnect();

      expect(mockPortInstance.close).toHaveBeenCalled();
    });

    it('should remove port listeners on disconnect', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
      };

      await manager.connect(config);
      await manager.disconnect();

      // The protocol session removes its listener, then the lifecycle clears the remaining port listeners.
      expect(mockPortInstance.removeAllListeners).toHaveBeenCalled();
    });

    it('should do nothing when not connected', async () => {
      await expect(manager.disconnect()).resolves.not.toThrow();
    });
  });

  describe('reconnect()', () => {
    it('should throw an error when there is no connection config', async () => {
      await expect(manager.reconnect()).rejects.toThrow();
    });

    it('should remove port listeners on reconnect', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
      };

      await manager.connect(config);
      // reconnect() creates a new port, so keep a reference to the old one
      const firstPort = mockPortInstance;
      await manager.reconnect();

      // The protocol session and lifecycle remove listeners from the old port.
      expect(firstPort.removeAllListeners).toHaveBeenCalled();
    });

    it('should stop the old RedDot session and start one poller on the new port', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.disag(),
        deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
      };
      await manager.connect(config);
      const firstPort = mockPortInstance;

      await manager.reconnect();
      const secondPort = mockPortInstance;

      expect(mockPortInstances).toHaveLength(2);
      expect(firstPort.removeListener).toHaveBeenCalledWith('data', expect.any(Function));
      expect(firstPort._events.data).toBeUndefined();
      expect(secondPort._events.data).toEqual(expect.any(Function));
      expect(firstPort.write).toHaveBeenCalledTimes(3);
      expect(secondPort.write).toHaveBeenCalledTimes(3);
      expect(secondPort.write.mock.calls.map((call: unknown[]) => call[0])).toEqual([
        Buffer.from([RED_DOT_ENQ]),
        Buffer.from(RED_DOT_SET_TARGET_TYPE_COMMAND),
        Buffer.from([RED_DOT_RIFLE_TARGET_TYPE]),
      ]);
    });

    // Port creation precedes the open callback and target handshake. Wait for either terminal event.
    function nextConnection(): Promise<void> {
      return new Promise((resolve, reject) => {
        const offConnected = manager.on('connected', () => {
          unsubscribe();
          resolve();
        });
        const offFailed = manager.on('reconnectFailed', ({ lastError }) => {
          unsubscribe();
          reject(lastError);
        });
        function unsubscribe() {
          offConnected();
          offFailed();
        }
      });
    }

    it('accepts the last established ID during automatic recovery only until its replacement connects', async () => {
      const first = await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
      });
      const connected = vi.fn();
      manager.on('connected', connected);
      const reconnected = nextConnection();
      mockPortInstance._events.error(new Error('serial failure'));
      expect(manager.isCurrentConnection(first.id)).toBe(true);
      expect(manager.isCurrentConnection(first.id, { requireConnected: true })).toBe(false);
      await reconnected;
      const replacement = connected.mock.calls[0]![0];
      expect(manager.isCurrentConnection(first.id)).toBe(false);
      expect(manager.isCurrentConnection(replacement.id)).toBe(true);
      expect(manager.isCurrentConnection(replacement.id, { requireConnected: true })).toBe(true);
    });

    it('should stop RedDot protocol work and reconnect when error is not followed by close', async () => {
      const disconnected = vi.fn();
      manager.on('disconnected', disconnected);
      const first = await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.disag(),
        deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
      });
      const firstPort = mockPortInstance;

      const reconnected = nextConnection();
      firstPort._events.error(new Error('serial failure'));
      await reconnected;

      expect(disconnected).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          id: first.id,
          deviceId: first.deviceId,
          isDisconnected: true,
          lastError: 'serial failure',
          disconnectedAt: expect.any(Date),
        }),
      );
      expect(firstPort.close).toHaveBeenCalledTimes(1);
      expect(mockPortInstances).toHaveLength(2);
      expect(mockPortInstance).not.toBe(firstPort);
      expect(mockPortInstance._events.data).toEqual(expect.any(Function));
      expect(mockPortInstance.write.mock.calls[0]![0]).toEqual(Buffer.from([RED_DOT_ENQ]));
    });

    it('should use the same disconnected recovery path after an ACK write failure', async () => {
      const registry = new AdapterRegistry();
      const disag = new DisagAdapter();
      registry.registerAdapter('DISAG', disag);
      registry.registerDeviceAdapter('DISAG_KT_RDT_ZIE_1_RIFLE', disag);
      manager = createManager(registry);
      manager.setSessionContextProvider(() => ({
        discipline: Discipline.airRifle10m(),
        mode: Mode.sighting(),
      }));
      const disconnected = vi.fn();
      const data = vi.fn();
      manager.on('disconnected', disconnected);
      manager.on('data', data);

      await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.disag(),
        deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
      });
      const firstPort = mockPortInstance;
      firstPort.write.mockImplementationOnce((_chunk: Buffer, callback?: Function) =>
        callback?.(new Error('ACK failed')),
      );

      const reconnected = nextConnection();
      firstPort._events.data(validRedDotFrame());
      await reconnected;

      expect(data).not.toHaveBeenCalled();
      expect(disconnected).toHaveBeenCalledTimes(1);
      expect(firstPort.close).toHaveBeenCalledTimes(1);
      expect(mockPortInstances).toHaveLength(2);
      expect(mockPortInstance).not.toBe(firstPort);
      expect(mockPortInstance.write.mock.calls[0]![0]).toEqual(Buffer.from([RED_DOT_ENQ]));
    });

    it('should surface a session discipline change instead of silently dropping later RedDot frames', async () => {
      const registry = new AdapterRegistry();
      const disag = new DisagAdapter();
      registry.registerAdapter('DISAG', disag);
      registry.registerDeviceAdapter('DISAG_KT_RDT_ZIE_1_RIFLE', disag);
      manager = createManager(registry);
      let discipline = Discipline.airRifle10m();
      manager.setSessionContextProvider(() => ({ discipline, mode: Mode.sighting() }));
      const data = vi.fn();
      const disconnected = vi.fn();
      manager.on('data', data);
      manager.on('disconnected', disconnected);

      await manager.connect({
        portName: 'COM3',
        manufacturer: TargetManufacturer.disag(),
        deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
      });
      const firstPort = mockPortInstance;
      discipline = Discipline.beamRifle10m();

      const reconnected = nextConnection();
      firstPort._events.data(validRedDotFrame());
      await expect(reconnected).rejects.toMatchObject({ code: 'INCOMPATIBLE_TARGET_DISCIPLINE' });

      expect(data).not.toHaveBeenCalled();
      expect(disconnected).toHaveBeenCalledTimes(1);
      expect(firstPort.close).toHaveBeenCalledTimes(1);
    });
  });

  describe('getStatus()', () => {
    it('should return DISCONNECTED status before connecting', () => {
      const status = manager.getStatus();

      expect(status.equals(ConnectionStatus.disconnected())).toBe(true);
    });

    it('should return CONNECTED status while connected', async () => {
      const config: USBConnectionConfig = {
        portName: 'COM3',
        manufacturer: TargetManufacturer.kohto(),
        deviceId: 'MT201',
      };

      await manager.connect(config);

      const status = manager.getStatus();

      expect(status.equals(ConnectionStatus.connected())).toBe(true);
    });
  });

  describe('setOnShotDetected()', () => {
    it('should delegate callback to the pipeline', () => {
      const callback = vi.fn();
      manager.setOnShotDetected(callback);

      // Verify no error is thrown — delegation is internal
      // The real verification is that USBDataPipeline receives the callback,
      // which is tested in USBDataPipeline.test.ts
      expect(() => manager.setOnShotDetected(callback)).not.toThrow();
    });
  });

  describe('listPorts()', () => {
    it('should retrieve a list of available ports', async () => {
      const ports = await manager.listPorts();

      expect(ports).toHaveLength(2);
      expect(ports[0]?.path).toBe('COM3');
      expect(ports[1]?.path).toBe('COM4');
    });
  });

  describe('Event listeners', () => {
    describe('on("connected")', () => {
      it('should invoke callback when connection is established', async () => {
        const config: USBConnectionConfig = {
          portName: 'COM3',
          manufacturer: TargetManufacturer.kohto(),
          deviceId: 'MT201',
        };

        const callback = vi.fn();
        manager.on('connected', callback);

        await manager.connect(config);

        expect(callback).toHaveBeenCalled();
        expect(callback).toHaveBeenCalledWith(
          expect.objectContaining({
            portPath: 'COM3',
            baudRate: 9600,
          }),
        );
      });
    });

    describe('on("disconnected")', () => {
      it('should not invoke callback for an explicit disconnect', async () => {
        const config: USBConnectionConfig = {
          portName: 'COM3',
          manufacturer: TargetManufacturer.kohto(),
          deviceId: 'MT201',
        };

        const callback = vi.fn();
        manager.on('disconnected', callback);

        await manager.connect(config);
        await manager.disconnect();

        expect(callback).not.toHaveBeenCalled();
      });
    });

    describe('unsubscribe', () => {
      it('should unsubscribe the listener using the unsubscribe function', async () => {
        const config: USBConnectionConfig = {
          portName: 'COM3',
          manufacturer: TargetManufacturer.kohto(),
          deviceId: 'MT201',
        };

        const callback = vi.fn();
        const unsubscribe = manager.on('connected', callback);

        unsubscribe();

        await manager.connect(config);

        expect(callback).not.toHaveBeenCalled();
      });
    });
  });

  async function flushPromises(): Promise<void> {
    for (let index = 0; index < 10; index += 1) {
      await Promise.resolve();
    }
  }
});
