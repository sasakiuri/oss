// SPDX-License-Identifier: Apache-2.0
import type { SerialPort } from 'serialport';

import type {
  SessionContextProvider,
  USBConnectionConfig,
} from '@/main/modules/connection/domain/IUSBConnectionManager';
import type { Mode } from '@/main/modules/session/domain/Mode';
import { findTargetDeviceDefinition, type TargetProtocolId } from '@/shared/target/targetDevices';

/** Data callbacks exposed by the hardware-independent USB data pipeline. */
export interface TargetProtocolHandlers {
  /** One delimited record and the arrival time of the data that completed it. */
  readonly onShotFrame: (frame: Buffer, receivedAt: Date) => void;
  /** Received data was discarded; the connection stays open. */
  readonly onReceiveError: (error: Error) => void;
  readonly onConnectionError: (error: Error) => void;
}

/** One protocol session bound to one open serial port. */
export interface TargetProtocolSession {
  start(): Promise<void>;
  stop(): void;
  sendMode(mode: Mode): Promise<void>;
}

/**
 * Hardware boundary for an electronic target protocol.
 *
 * Implementations own device-specific port setup, framing, handshakes, and
 * outbound commands, and deliver whole records. USBConnectionManager only
 * coordinates their lifecycle.
 */
export interface TargetProtocol {
  readonly id: string;

  matches(config: USBConnectionConfig): boolean;

  /** Validates identity and active-session constraints before opening a port. */
  validate(config: USBConnectionConfig, sessionContextProvider: SessionContextProvider | null): void;

  createSession(
    port: SerialPort,
    config: USBConnectionConfig,
    getSessionContextProvider: () => SessionContextProvider | null,
    handlers: TargetProtocolHandlers,
  ): TargetProtocolSession;
}

/** Whether the definition of the configured device names this protocol. */
export function declaresProtocol(config: USBConnectionConfig, protocolId: TargetProtocolId): boolean {
  return findTargetDeviceDefinition(config.deviceId)?.protocol === protocolId;
}
