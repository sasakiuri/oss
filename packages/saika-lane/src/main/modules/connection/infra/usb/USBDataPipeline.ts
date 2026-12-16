// SPDX-License-Identifier: MIT
import type {
  SessionContextProvider,
  USBConnectionConfig,
} from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { ShotData } from '@/main/modules/connection/domain/ShotData';
import type { AdapterContext } from '@/main/modules/target/domain/AdapterContext';
import type { ITargetDataConverter } from '@/main/modules/target/domain/ITargetDataConverter';
import type { RawData } from '@/main/modules/target/domain/RawData';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { toError } from '@/main/shared-infra/errors/toError';
import { getLogger } from '@/main/shared-infra/logging/createLogger';

import type { USBEventEmitter } from './USBEventEmitter';

/**
 * USBDataPipeline
 *
 * Conversion pipeline for the records a target protocol delimits.
 * Converts each record to ShotData through the device adapters and emits it.
 */
export class USBDataPipeline {
  readonly dataConversionService: ITargetDataConverter;
  private shotNumberCounter = 0;
  private sessionContextProvider: SessionContextProvider | null = null;
  private onShotDetected: (() => void) | null = null;

  constructor(
    dataConversionService: ITargetDataConverter,
    private readonly emitter: USBEventEmitter,
  ) {
    this.dataConversionService = dataConversionService;
  }

  setSessionContextProvider(provider: SessionContextProvider): void {
    this.sessionContextProvider = provider;
  }

  /** Runs once per converted shot before persistence, for immediate sound feedback. */
  setOnShotDetected(callback: () => void): void {
    this.onShotDetected = callback;
  }

  resetCounter(): void {
    this.shotNumberCounter = 0;
  }

  /** Reports received data a protocol discarded; the connection stays open. */
  reportReceiveError(error: Error): void {
    getLogger().error('Data parse error', 'usb', { error: error.stack });
    this.emitter.emit('error', { error, recoverable: true });
  }

  /**
   * Processes one shot frame already delimited by a target protocol, so
   * control bytes and partial frames cannot trigger shot notifications.
   */
  processShotFrame(frame: Buffer, receivedAt: Date, config: USBConnectionConfig): void {
    try {
      const rawData: RawData = Object.freeze({
        raw: Buffer.from(frame),
        timestamp: new Date(receivedAt.getTime()),
        manufacturer: config.manufacturer,
      });
      this.convertAndEmit(rawData, config);
    } catch (error) {
      getLogger().error(
        'Protocol shot frame processing error',
        'usb',
        error instanceof Error ? { error: error.stack } : { error: String(error) },
      );
      this.emitter.emit('error', { error: toError(error), recoverable: true });
    }
  }

  private convertAndEmit(rawData: RawData, config: USBConnectionConfig): void {
    const logger = getLogger();

    try {
      if (!this.sessionContextProvider) {
        throw ErrorCatalog.createError('SESSION_NOT_FOUND');
      }

      const { discipline, mode } = this.sessionContextProvider();
      const shotNumber = this.shotNumberCounter + 1;
      const context: AdapterContext = {
        shotNumber,
        discipline,
        mode,
      };

      const deviceId = config.deviceId;
      const shot = deviceId
        ? this.dataConversionService.convertByDeviceId(rawData, deviceId, context)
        : this.dataConversionService.convert(rawData, context);
      this.shotNumberCounter = shotNumber;

      const shotData: ShotData = {
        x: shot.impactPoint !== null ? shot.impactPoint.x : null,
        y: shot.impactPoint !== null ? shot.impactPoint.y : null,
        timestamp: shot.timestamp,
        score: shot.score.value,
        mode: shot.mode.value,
        raw: rawData.raw,
      };

      logger.debug('[USB] ShotData created', 'usb', { rawLength: shotData.raw?.length ?? 0 });

      this.notifyShotDetected();
      this.emitter.emit('data', shotData);
    } catch (conversionError) {
      logger.error(
        'Shot conversion error',
        'usb',
        conversionError instanceof Error ? { error: conversionError.stack } : { error: String(conversionError) },
      );
      this.emitter.emit('error', { error: toError(conversionError), recoverable: true });
    }
  }

  private notifyShotDetected(): void {
    try {
      this.onShotDetected?.();
    } catch {
      /* non-critical: sound notification failure must not block data processing */
    }
  }
}
