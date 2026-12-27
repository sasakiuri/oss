// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import {
  type RedDotCommand,
  type RedDotSerialPort,
  writeRedDotCommand,
} from '@/main/modules/connection/infra/usb/reddot/RedDotPort';

function createPort() {
  return {
    write: vi.fn<RedDotSerialPort['write']>((_data, written) => written(null)),
    drain: vi.fn<RedDotSerialPort['drain']>((drained) => drained(null)),
  };
}

describe('writeRedDotCommand', () => {
  const wireBytes = {
    PROBE_ENQ: [0x05],
    SET_TARGET_TYPE: [0x11, 0x00, 0x01],
    TARGET_TYPE_RIFLE: [0x01],
    TARGET_TYPE_PISTOL: [0x00],
    RIFLE_FALLBACK_SYNC: [0x01],
    ENQ: [0x05],
    ACK: [0x06],
    NAK: [0x15],
  } satisfies Record<RedDotCommand, number[]>;

  it.each(Object.keys(wireBytes) as RedDotCommand[])('writes the bytes for %s and drains the port', async (command) => {
    const port = createPort();
    await writeRedDotCommand(port, command, () => true);
    expect(port.write).toHaveBeenCalledExactlyOnceWith(Buffer.from(wireBytes[command]), expect.any(Function));
    expect(port.drain).toHaveBeenCalledOnce();
  });

  it('discards a command queued before a stop', async () => {
    const port = createPort();
    await writeRedDotCommand(port, 'ACK', () => false);
    expect(port.write).not.toHaveBeenCalled();
    expect(port.drain).not.toHaveBeenCalled();
  });

  it.each([null, new Error('late write')])('skips the drain when a stale write completes with %s', async (error) => {
    const port = createPort();
    let active = true;
    port.write.mockImplementationOnce(() => false);
    const pending = writeRedDotCommand(port, 'ACK', () => active);
    active = false;
    port.write.mock.calls[0]![1](error);
    await pending;
    expect(port.drain).not.toHaveBeenCalled();
  });

  it('keeps the original reason when a driver throws a non-Error value', async () => {
    const port = createPort();
    port.drain.mockImplementationOnce(() => {
      throw 'device disconnected';
    });
    await expect(writeRedDotCommand(port, 'NAK', () => true)).rejects.toMatchObject({
      code: 'USB_WRITE_FAILED',
      metadata: { command: 'NAK', stage: 'drain', reason: 'device disconnected' },
      cause: undefined,
    });
  });
});
