// SPDX-License-Identifier: Apache-2.0
import { app } from 'electron';
import type { SerialPort } from 'serialport';

import type {
  SessionContextProvider,
  USBConnectionConfig,
} from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { Mode } from '@/main/modules/session/domain/Mode';
import { toError } from '@/main/shared-infra/errors/toError';
import { getLogger } from '@/main/shared-infra/logging/createLogger';

import { writeModeCommand } from '../protocol/ModeCommandWriter';
import type { TargetProtocol, TargetProtocolHandlers, TargetProtocolSession } from '../protocol/TargetProtocol';

import { MT201LineFraming } from './MT201LineFraming';

/**
 * Operationally proven MT-201 receive path: the target streams one text record
 * per line and takes unterminated S/R mode commands.
 */
export class MT201TargetProtocol<Id extends string> implements TargetProtocol {
  constructor(
    readonly id: Id,
    private readonly matcher: (config: USBConnectionConfig) => boolean,
  ) {}

  matches(config: USBConnectionConfig): boolean {
    return this.matcher(config);
  }

  validate(_config: USBConnectionConfig, _sessionContextProvider: SessionContextProvider | null): void {
    // The established MT-201 path relies on device selection to constrain the
    // discipline and performs record validation in the adapter.
  }

  createSession(
    port: SerialPort,
    config: USBConnectionConfig,
    _getSessionContextProvider: () => SessionContextProvider | null,
    handlers: TargetProtocolHandlers,
  ): TargetProtocolSession {
    return new MT201ProtocolSession(this.id, port, config, handlers);
  }
}

export class MT201ProtocolSession implements TargetProtocolSession {
  private running = false;
  private readonly framing: MT201LineFraming;

  private readonly dataListener = (chunk: Buffer): void => {
    const logger = getLogger();
    if (logger.isLevelEnabled('debug')) {
      logger.debug('[USB] data event received', 'usb', {
        protocolId: this.protocolId,
        chunkLength: chunk.length,
        chunkHexPreview: chunk.subarray(0, 32).toString('hex'),
      });
    }
    this.receive(chunk);
  };

  private readonly readableListener = (): void => {
    const logger = getLogger();
    logger.debug('[USB] readable event fired - attempting to read', 'usb', { protocolId: this.protocolId });

    let chunk: Buffer | null;
    while ((chunk = this.port.read()) !== null) {
      if (logger.isLevelEnabled('debug')) {
        logger.debug('[USB] read() returned chunk', 'usb', {
          protocolId: this.protocolId,
          chunkLength: chunk.length,
          chunkHexPreview: chunk.subarray(0, 32).toString('hex'),
        });
      }
      this.receive(chunk);
    }
  };

  constructor(
    private readonly protocolId: string,
    private readonly port: SerialPort,
    private readonly config: USBConnectionConfig,
    private readonly handlers: TargetProtocolHandlers,
  ) {
    this.framing = new MT201LineFraming(config.manufacturer.value);
  }

  async start(): Promise<void> {
    if (this.running) {
      this.stop();
    }

    const logger = getLogger();
    const useReadableMode = !app.isPackaged && process.env.USE_READABLE_MODE === 'true';
    logger.debug('[USB] MT-201 protocol session starting', 'usb', {
      protocolId: this.protocolId,
      deviceId: this.config.deviceId,
      eventMode: useReadableMode ? 'readable' : 'data',
    });

    this.running = true;
    if (useReadableMode) {
      this.port.on('readable', this.readableListener);
    } else {
      this.port.on('data', this.dataListener);
    }
  }

  /** Stops reading and discards a partial line, so a later session never joins it. */
  stop(): void {
    if (!this.running) {
      return;
    }

    this.port.removeListener('data', this.dataListener);
    this.port.removeListener('readable', this.readableListener);
    this.running = false;
    this.framing.clear();
  }

  sendMode(mode: Mode): Promise<void> {
    return writeModeCommand(this.port, mode, this.protocolId);
  }

  /** Every record a chunk completes carries that chunk's arrival time. */
  private receive(chunk: Buffer): void {
    const receivedAt = new Date();
    let frames: Buffer[];
    try {
      frames = this.framing.push(chunk, receivedAt);
    } catch (error) {
      this.handlers.onReceiveError(toError(error));
      return;
    }
    for (const frame of frames) {
      this.handlers.onShotFrame(frame, receivedAt);
    }
  }
}
