// SPDX-License-Identifier: Apache-2.0
import type { SerialPort } from 'serialport';

import type {
  SessionContextProvider,
  USBConnectionConfig,
} from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { Mode } from '@/main/modules/session/domain/Mode';
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { toError } from '@/main/shared-infra/errors/toError';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import type { Discipline } from '@/shared/ipc/schemas/common';
import { findTargetDeviceDefinition } from '@/shared/target/targetDevices';

import {
  declaresProtocol,
  type TargetProtocol,
  type TargetProtocolHandlers,
  type TargetProtocolSession,
} from '../protocol/TargetProtocol';

import { RedDotProtocolSession, type RedDotTargetType } from './RedDotProtocolSession';

/** The target type the handshake selects for the discipline of a RedDot profile. */
const RED_DOT_TARGET_TYPES: Partial<Record<Discipline, RedDotTargetType>> = {
  AIR_RIFLE_10M: 'RIFLE',
  AIR_PISTOL_10M: 'PISTOL',
};

/** The discipline of a RedDot device; each RedDot profile supports exactly one. */
function redDotDiscipline(deviceId: string | undefined): Discipline | null {
  const definition = findTargetDeviceDefinition(deviceId);
  return definition?.protocol === 'DISAG_RED_DOT' ? (definition.supportedDisciplines[0] ?? null) : null;
}

/** The wire target type of a RedDot device, or null for any other device. */
export function redDotTargetType(deviceId: string | undefined): RedDotTargetType | null {
  const discipline = redDotDiscipline(deviceId);
  return discipline === null ? null : (RED_DOT_TARGET_TYPES[discipline] ?? null);
}

/** Hardware protocol boundary for both KT RDT ZIE 1 target profiles. */
export class RedDotTargetProtocol implements TargetProtocol {
  readonly id = 'DISAG_RED_DOT';

  matches(config: USBConnectionConfig): boolean {
    return config.manufacturer.value === 'DISAG' || declaresProtocol(config, this.id);
  }

  validate(config: USBConnectionConfig, sessionContextProvider: SessionContextProvider | null): void {
    const isDisag = config.manufacturer.value === 'DISAG';
    const isRedDot = declaresProtocol(config, this.id);
    if ((isDisag && !isRedDot) || (isRedDot && !isDisag)) {
      throw ErrorCatalog.createError('INVALID_TARGET', {
        reason: 'DISAG RedDot requires matching manufacturer and device ID',
        manufacturer: config.manufacturer.value,
        deviceId: config.deviceId,
      });
    }

    const requiredDiscipline = redDotDiscipline(config.deviceId);
    if (requiredDiscipline === null) {
      throw ErrorCatalog.createError('INVALID_TARGET', {
        reason: 'Unsupported RedDot device ID',
        deviceId: config.deviceId,
      });
    }

    const currentDiscipline = readDiscipline(sessionContextProvider);
    if (currentDiscipline !== requiredDiscipline) {
      throw ErrorCatalog.createError('INCOMPATIBLE_TARGET_DISCIPLINE', {
        deviceId: config.deviceId,
        currentDiscipline,
        requiredDiscipline,
      });
    }
  }

  createSession(
    port: SerialPort,
    config: USBConnectionConfig,
    getSessionContextProvider: () => SessionContextProvider | null,
    handlers: TargetProtocolHandlers,
  ): TargetProtocolSession {
    const targetType = redDotTargetType(config.deviceId);
    if (targetType === null) {
      throw ErrorCatalog.createError('INVALID_TARGET', {
        reason: 'Unsupported RedDot target type',
        deviceId: config.deviceId,
      });
    }

    return new RedDotTargetProtocolSession(
      port,
      targetType,
      () => this.validate(config, getSessionContextProvider()),
      handlers,
    );
  }
}

class RedDotTargetProtocolSession implements TargetProtocolSession {
  private readonly session: RedDotProtocolSession;
  private generation = 0;
  private running = false;

  constructor(
    private readonly port: SerialPort,
    targetType: RedDotTargetType,
    private readonly validateContext: () => void,
    handlers: TargetProtocolHandlers,
  ) {
    this.session = new RedDotProtocolSession(port, {
      targetType,
      onFrame: (frame, receivedAt) => {
        try {
          // The active competition can change while the port remains open.
          this.validateContext();
          handlers.onShotFrame(frame, receivedAt);
        } catch (error) {
          handlers.onConnectionError(toError(error));
        }
      },
      onConnectionError: handlers.onConnectionError,
    });
  }

  async start(): Promise<void> {
    if (this.running) {
      this.stop();
    }

    const generation = ++this.generation;
    this.running = true;

    try {
      this.validateContext();
      await disableControlSignals(this.port);
      this.ensureActive(generation);

      // The active competition may have changed while the asynchronous port
      // control operation was pending.
      this.validateContext();
      await this.session.start();
      this.ensureActive(generation);

      // The handshake can take more than a second when the Rifle fallback is
      // used. Do not report a ready connection if the active competition
      // changed while the target type was being initialized.
      this.validateContext();
    } catch (error) {
      if (this.isActive(generation)) {
        this.running = false;
        this.generation += 1;
        this.session.stop();
      }
      throw error;
    }
  }

  stop(): void {
    this.running = false;
    this.generation += 1;
    this.session.stop();
  }

  sendMode(_mode: Mode): Promise<void> {
    getLogger().debug('[USB] sendMode: RedDot uses session mode; serial write skipped', 'usb');
    return Promise.resolve();
  }

  private ensureActive(generation: number): void {
    if (this.isActive(generation)) {
      return;
    }

    throw ErrorCatalog.createError('CONNECTION_FAILED', {
      reason: 'RedDot target protocol initialization was cancelled',
    });
  }

  private isActive(generation: number): boolean {
    return this.running && this.generation === generation;
  }
}

function readDiscipline(sessionContextProvider: SessionContextProvider | null): string {
  try {
    return sessionContextProvider?.().discipline.value ?? 'NONE';
  } catch {
    return 'NONE';
  }
}

function disableControlSignals(port: SerialPort): Promise<void> {
  const configurablePort = port as SerialPort & {
    set?: (options: { dtr: boolean; rts: boolean }, callback: (error?: Error | null) => void) => void;
  };
  if (typeof configurablePort.set !== 'function') {
    return Promise.resolve();
  }

  return new Promise((resolve, reject) => {
    configurablePort.set?.({ dtr: false, rts: false }, (error) => {
      if (error) {
        reject(
          ErrorCatalog.createError('CONNECTION_FAILED', { reason: 'Failed to disable DTR/RTS for RedDot' }, error),
        );
        return;
      }
      resolve();
    });
  });
}
