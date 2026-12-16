// SPDX-License-Identifier: MIT
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type { USBConnectionConfig } from '@/main/modules/connection/domain/IUSBConnectionManager';
import { USBDataPipeline } from '@/main/modules/connection/infra/usb/USBDataPipeline';
import { USBEventEmitter } from '@/main/modules/connection/infra/usb/USBEventEmitter';
import { Discipline } from '@/main/modules/session/domain/Discipline';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import { Mode } from '@/main/modules/session/domain/Mode';
import { Score } from '@/main/modules/session/domain/Score';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';

// Mock Electron
vi.mock('electron', () => ({
  app: { isPackaged: false },
}));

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

describe('USBDataPipeline', () => {
  let emitter: USBEventEmitter;
  let mockConversionService: {
    convert: ReturnType<typeof vi.fn>;
    convertByDeviceId: ReturnType<typeof vi.fn>;
  };
  let pipeline: USBDataPipeline;
  let config: USBConnectionConfig;
  const frame = Buffer.from('test');

  beforeEach(() => {
    emitter = new USBEventEmitter();
    mockConversionService = {
      convert: vi.fn(),
      convertByDeviceId: vi.fn(),
    };

    pipeline = new USBDataPipeline(mockConversionService as any, emitter);
    pipeline.setSessionContextProvider(() => ({
      discipline: Discipline.beamRifle10m(),
      mode: Mode.sighting(),
    }));
    config = {
      portName: 'COM3',
      manufacturer: TargetManufacturer.custom(),
      baudRate: 9600,
    };
  });

  describe('onShotDetected callback', () => {
    it('should notify after conversion and before emitting shot data', () => {
      const callOrder: string[] = [];
      pipeline.setOnShotDetected(() => callOrder.push('callback'));
      mockConversionService.convert.mockImplementation(() => {
        callOrder.push('convert');
        return { impactPoint: null, score: Score.miss(), timestamp: new Date(), mode: Mode.sighting() };
      });
      emitter.on('data', () => callOrder.push('data'));

      pipeline.processShotFrame(frame, new Date(), config);

      expect(callOrder).toEqual(['convert', 'callback', 'data']);
    });

    it('should not throw an error when no callback is set', () => {
      mockConversionService.convert.mockReturnValue({
        impactPoint: null,
        score: Score.miss(),
        timestamp: new Date(),
        mode: Mode.sighting(),
      });

      expect(() => pipeline.processShotFrame(frame, new Date(), config)).not.toThrow();
    });
  });

  describe('frame conversion', () => {
    it('should convert a frame to ShotData and emit a data event', () => {
      mockConversionService.convert.mockReturnValue({
        impactPoint: new ImpactPoint(5.5, 3.2),
        score: new Score(98),
        timestamp: new Date('2026-01-01T00:00:00Z'),
        mode: Mode.match(),
      });

      const callback = vi.fn();
      emitter.on('data', callback);

      pipeline.processShotFrame(frame, new Date(), config);

      expect(callback).toHaveBeenCalledTimes(1);
      expect(callback).toHaveBeenCalledWith(expect.objectContaining({ x: 5.5, y: 3.2, score: 98 }));
    });

    it('should convert by manufacturer when no deviceId is specified', () => {
      const receivedAt = new Date('2026-01-01T00:00:00Z');
      mockConversionService.convert.mockReturnValue({
        impactPoint: new ImpactPoint(1.0, 2.0),
        score: new Score(100),
        timestamp: receivedAt,
        mode: Mode.match(),
      });

      pipeline.processShotFrame(frame, receivedAt, config);

      expect(mockConversionService.convert).toHaveBeenCalledWith(
        { raw: frame, timestamp: receivedAt, manufacturer: config.manufacturer },
        expect.objectContaining({ shotNumber: 1 }),
      );
      expect(mockConversionService.convertByDeviceId).not.toHaveBeenCalled();
    });

    it('should use convertByDeviceId when deviceId is specified', () => {
      const configWithDevice: USBConnectionConfig = {
        ...config,
        deviceId: 'MT201',
      };
      mockConversionService.convertByDeviceId.mockReturnValue({
        impactPoint: new ImpactPoint(1.0, 2.0),
        score: new Score(100),
        timestamp: new Date(),
        mode: Mode.match(),
      });

      pipeline.processShotFrame(frame, new Date(), configWithDevice);

      expect(mockConversionService.convertByDeviceId).toHaveBeenCalledWith(
        expect.objectContaining({ raw: frame }),
        'MT201',
        expect.objectContaining({
          shotNumber: expect.any(Number),
          discipline: expect.anything(),
          mode: expect.anything(),
        }),
      );
      expect(mockConversionService.convert).not.toHaveBeenCalled();
    });

    it('should hand the converter a frozen record', () => {
      mockConversionService.convert.mockReturnValue({
        impactPoint: null,
        score: Score.miss(),
        timestamp: new Date(),
        mode: Mode.sighting(),
      });

      pipeline.processShotFrame(frame, new Date(), config);

      expect(Object.isFrozen(mockConversionService.convert.mock.calls[0]![0])).toBe(true);
    });

    it('should emit an error event on conversion error (recoverable: true)', () => {
      mockConversionService.convert.mockImplementation(() => {
        throw new Error('Conversion error');
      });

      const errorCallback = vi.fn();
      emitter.on('error', errorCallback);

      pipeline.processShotFrame(frame, new Date(), config);

      expect(errorCallback).toHaveBeenCalledTimes(1);
      expect(errorCallback).toHaveBeenCalledWith(expect.objectContaining({ recoverable: true }));
    });

    it('should process consecutive frames sequentially', () => {
      mockConversionService.convert
        .mockReturnValueOnce({
          impactPoint: new ImpactPoint(1.0, 1.0),
          score: new Score(100),
          timestamp: new Date(),
          mode: Mode.match(),
        })
        .mockReturnValueOnce({
          impactPoint: new ImpactPoint(2.0, 2.0),
          score: new Score(90),
          timestamp: new Date(),
          mode: Mode.match(),
        });

      const callback = vi.fn();
      emitter.on('data', callback);

      pipeline.processShotFrame(Buffer.from('data1'), new Date(), config);
      pipeline.processShotFrame(Buffer.from('data2'), new Date(), config);

      expect(callback).toHaveBeenCalledTimes(2);
    });

    it('should emit an error event when session context provider is not set', () => {
      const pipelineNoCtx = new USBDataPipeline(mockConversionService as any, emitter);

      const errorCallback = vi.fn();
      emitter.on('error', errorCallback);

      pipelineNoCtx.processShotFrame(frame, new Date(), config);

      expect(errorCallback).toHaveBeenCalledTimes(1);
      expect(errorCallback).toHaveBeenCalledWith(expect.objectContaining({ recoverable: true }));
    });

    it('should emit an error event when context provider throws', () => {
      pipeline.setSessionContextProvider(() => {
        throw new Error('No active session');
      });

      const errorCallback = vi.fn();
      emitter.on('error', errorCallback);

      pipeline.processShotFrame(frame, new Date(), config);

      expect(errorCallback).toHaveBeenCalledTimes(1);
      expect(errorCallback).toHaveBeenCalledWith(expect.objectContaining({ recoverable: true }));
    });
  });

  describe('reportReceiveError()', () => {
    it('should emit a recoverable error event for data a protocol discarded', () => {
      const error = new Error('Parse error');
      const errorCallback = vi.fn();
      emitter.on('error', errorCallback);

      pipeline.reportReceiveError(error);

      expect(errorCallback).toHaveBeenCalledTimes(1);
      expect(errorCallback).toHaveBeenCalledWith({ error, recoverable: true });
    });
  });

  describe('processShotFrame()', () => {
    const redDotConfig: USBConnectionConfig = {
      portName: 'COM3',
      manufacturer: TargetManufacturer.disag(),
      deviceId: 'DISAG_KT_RDT_ZIE_1_RIFLE',
      baudRate: 9600,
    };

    it('converts by the exact RedDot device ID', () => {
      const frame = Buffer.alloc(59, 0x30);
      const receivedAt = new Date('2026-08-08T00:00:00.000Z');
      mockConversionService.convertByDeviceId.mockReturnValue({
        impactPoint: new ImpactPoint(3, 4),
        score: new Score(90),
        timestamp: receivedAt,
        mode: Mode.sighting(),
      });

      pipeline.processShotFrame(frame, receivedAt, redDotConfig);

      expect(mockConversionService.convertByDeviceId).toHaveBeenCalledWith(
        expect.objectContaining({
          raw: expect.any(Buffer),
          timestamp: receivedAt,
          manufacturer: redDotConfig.manufacturer,
        }),
        'DISAG_KT_RDT_ZIE_1_RIFLE',
        expect.objectContaining({ shotNumber: 1 }),
      );
      expect(mockConversionService.convert).not.toHaveBeenCalled();
    });

    it('accepts validated frames for the RedDot pistol profile', () => {
      const receivedAt = new Date('2026-08-08T00:00:00.000Z');
      const pistolConfig: USBConnectionConfig = {
        ...redDotConfig,
        deviceId: 'DISAG_KT_RDT_ZIE_1_PISTOL',
      };
      mockConversionService.convertByDeviceId.mockReturnValue({
        impactPoint: new ImpactPoint(3, 4),
        score: new Score(103),
        timestamp: receivedAt,
        mode: Mode.match(),
      });

      pipeline.processShotFrame(Buffer.alloc(59), receivedAt, pistolConfig);

      expect(mockConversionService.convertByDeviceId).toHaveBeenCalledWith(
        expect.any(Object),
        'DISAG_KT_RDT_ZIE_1_PISTOL',
        expect.any(Object),
      );
    });

    it('plays the shot notification once immediately before emitting data', () => {
      const callOrder: string[] = [];
      const receivedAt = new Date('2026-08-08T00:00:00.000Z');
      pipeline.setOnShotDetected(() => callOrder.push('sound'));
      emitter.on('data', () => callOrder.push('data'));
      mockConversionService.convertByDeviceId.mockReturnValue({
        impactPoint: new ImpactPoint(3, 4),
        score: new Score(90),
        timestamp: receivedAt,
        mode: Mode.sighting(),
      });

      pipeline.processShotFrame(Buffer.alloc(59), receivedAt, redDotConfig);

      expect(callOrder).toEqual(['sound', 'data']);
    });

    it('does not play a shot notification or emit data when conversion fails', () => {
      const sound = vi.fn();
      const data = vi.fn();
      const error = vi.fn();
      pipeline.setOnShotDetected(sound);
      emitter.on('data', data);
      emitter.on('error', error);
      mockConversionService.convertByDeviceId.mockImplementation(() => {
        throw new Error('invalid frame');
      });

      pipeline.processShotFrame(Buffer.alloc(59), new Date(), redDotConfig);

      expect(sound).not.toHaveBeenCalled();
      expect(data).not.toHaveBeenCalled();
      expect(error).toHaveBeenCalledWith(expect.objectContaining({ recoverable: true }));
    });
  });

  describe('protocol-independent shot frames', () => {
    const bpt216Config: USBConnectionConfig = {
      portName: 'COM3',
      manufacturer: TargetManufacturer.kohto(),
      deviceId: 'BPT216',
      baudRate: 115200,
    };

    it('converts by the exact device ID', () => {
      const frame = Buffer.from('10.90,123,-456,0,0,T');
      const receivedAt = new Date('2026-08-14T00:00:00.000Z');
      mockConversionService.convertByDeviceId.mockReturnValue({
        impactPoint: new ImpactPoint(1.23, -4.56),
        score: new Score(109),
        timestamp: receivedAt,
        mode: Mode.match(),
      });

      pipeline.processShotFrame(frame, receivedAt, bpt216Config);

      expect(mockConversionService.convertByDeviceId).toHaveBeenCalledWith(
        expect.objectContaining({ raw: frame, timestamp: receivedAt, manufacturer: bpt216Config.manufacturer }),
        'BPT216',
        expect.objectContaining({ shotNumber: 1 }),
      );
    });

    it('notifies only after successful conversion and does not consume a shot number on failure', () => {
      const callOrder: string[] = [];
      const error = vi.fn();
      const receivedAt = new Date('2026-08-14T00:00:00.000Z');
      pipeline.setOnShotDetected(() => callOrder.push('sound'));
      emitter.on('data', () => callOrder.push('data'));
      emitter.on('error', error);
      mockConversionService.convertByDeviceId
        .mockImplementationOnce(() => {
          throw new Error('invalid terminal frame');
        })
        .mockReturnValueOnce({
          impactPoint: new ImpactPoint(1.23, -4.56),
          score: new Score(109),
          timestamp: receivedAt,
          mode: Mode.match(),
        });

      pipeline.processShotFrame(Buffer.from('bad,T'), receivedAt, bpt216Config);
      pipeline.processShotFrame(Buffer.from('10.90,123,-456,0,0,T'), receivedAt, bpt216Config);

      expect(callOrder).toEqual(['sound', 'data']);
      expect(error).toHaveBeenCalledTimes(1);
      expect(mockConversionService.convertByDeviceId.mock.calls[1]?.[2]).toMatchObject({ shotNumber: 1 });
    });

    it('routes canonical and legacy BPT-216 IDs without device-specific pipeline branches', () => {
      const receivedAt = new Date('2026-08-14T00:00:00.000Z');
      mockConversionService.convertByDeviceId.mockReturnValue({
        impactPoint: new ImpactPoint(0, 0),
        score: new Score(109),
        timestamp: receivedAt,
        mode: Mode.match(),
      });

      pipeline.processShotFrame(Buffer.from('10.90,0,0,0,0,T'), receivedAt, bpt216Config);
      pipeline.processShotFrame(Buffer.from('10.90,0,0,0,0,T'), receivedAt, {
        ...bpt216Config,
        deviceId: 'BP216',
      });

      expect(mockConversionService.convertByDeviceId).toHaveBeenCalledTimes(2);
      expect(mockConversionService.convertByDeviceId.mock.calls.map((call) => call[1])).toEqual(['BPT216', 'BP216']);
    });
  });

  describe('resetCounter()', () => {
    it('should reset the shot number counter', () => {
      mockConversionService.convert.mockReturnValue({
        impactPoint: new ImpactPoint(1.0, 2.0),
        score: new Score(100),
        timestamp: new Date(),
        mode: Mode.match(),
      });

      // Process 2 shots
      pipeline.processShotFrame(Buffer.from('shot1'), new Date(), config);
      pipeline.processShotFrame(Buffer.from('shot2'), new Date(), config);

      // Verify shotNumber incremented to 2
      const lastContext = mockConversionService.convert.mock.calls[1]![1];
      expect(lastContext.shotNumber).toBe(2);

      // Reset counter
      pipeline.resetCounter();

      // Process another shot
      pipeline.processShotFrame(Buffer.from('shot3'), new Date(), config);

      // Should be 1 again after reset
      const resetContext = mockConversionService.convert.mock.calls[2]![1];
      expect(resetContext.shotNumber).toBe(1);
    });
  });

  describe('setSessionContextProvider()', () => {
    it('should pass the configured provider discipline/mode to the context', () => {
      pipeline.setSessionContextProvider(() => ({
        discipline: Discipline.airRifle10m(),
        mode: Mode.match(),
      }));

      mockConversionService.convert.mockReturnValue({
        impactPoint: new ImpactPoint(1.0, 2.0),
        score: new Score(100),
        timestamp: new Date(),
        mode: Mode.match(),
      });

      pipeline.processShotFrame(frame, new Date(), config);

      const context = mockConversionService.convert.mock.calls[0]![1];
      expect(context.discipline.value).toBe('AIR_RIFLE_10M');
      expect(context.mode.value).toBe('MATCH');
    });
  });
});
