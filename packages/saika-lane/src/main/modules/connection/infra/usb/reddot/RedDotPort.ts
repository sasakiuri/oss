// SPDX-License-Identifier: Apache-2.0
import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { errorMessage } from '@/shared/errors/errorMessage';

export interface RedDotSerialPort {
  on(event: 'data', listener: (chunk: Buffer) => void): unknown;
  removeListener(event: 'data', listener: (chunk: Buffer) => void): unknown;
  write(data: Buffer, callback: (error?: Error | null) => void): unknown;
  drain(callback: (error?: Error | null) => void): unknown;
}

export const RED_DOT_ENQ = 0x05;
export const RED_DOT_ACK = 0x06;
export const RED_DOT_NAK = 0x15;
export const RED_DOT_SET_TARGET_TYPE_COMMAND = [0x11, 0x00, 0x01] as const;
export const RED_DOT_RIFLE_TARGET_TYPE = 0x01;
export const RED_DOT_PISTOL_TARGET_TYPE = 0x00;

// Commands with the same bytes still identify different operations in error reports.
const commandBytes = {
  PROBE_ENQ: [RED_DOT_ENQ],
  SET_TARGET_TYPE: RED_DOT_SET_TARGET_TYPE_COMMAND,
  TARGET_TYPE_RIFLE: [RED_DOT_RIFLE_TARGET_TYPE],
  TARGET_TYPE_PISTOL: [RED_DOT_PISTOL_TARGET_TYPE],
  RIFLE_FALLBACK_SYNC: [RED_DOT_RIFLE_TARGET_TYPE],
  ENQ: [RED_DOT_ENQ],
  ACK: [RED_DOT_ACK],
  NAK: [RED_DOT_NAK],
} as const;

export type RedDotCommand = keyof typeof commandBytes;

/** Complete a write only after the port drains. Late callbacks belong to their original session. */
export function writeRedDotCommand(
  port: Pick<RedDotSerialPort, 'write' | 'drain'>,
  command: RedDotCommand,
  isActive: () => boolean,
): Promise<void> {
  return new Promise((resolve, reject) => {
    function fail(stage: 'write' | 'drain', cause: unknown): void {
      reject(
        ErrorCatalog.createError(
          'USB_WRITE_FAILED',
          { command, stage, reason: errorMessage(cause) },
          cause instanceof Error ? cause : undefined,
        ),
      );
    }

    function drained(error?: Error | null): void {
      if (isActive() && error) return fail('drain', error);
      resolve();
    }

    function written(error?: Error | null): void {
      if (!isActive()) return resolve();
      if (error) return fail('write', error);
      try {
        port.drain(drained);
      } catch (cause) {
        fail('drain', cause);
      }
    }

    if (!isActive()) return resolve();
    try {
      port.write(Buffer.from(commandBytes[command]), written);
    } catch (cause) {
      fail('write', cause);
    }
  });
}
