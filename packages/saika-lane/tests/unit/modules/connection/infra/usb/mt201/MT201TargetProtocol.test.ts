// SPDX-License-Identifier: Apache-2.0
import type { SerialPort } from 'serialport';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { USBConnectionConfig } from '@/main/modules/connection/domain/IUSBConnectionManager';
import { MT201ProtocolSession } from '@/main/modules/connection/infra/usb/mt201/MT201TargetProtocol';
import type { TargetProtocolHandlers } from '@/main/modules/connection/infra/usb/protocol/TargetProtocol';
import { Mode } from '@/main/modules/session/domain/Mode';
import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';

vi.mock('electron', () => ({ app: { isPackaged: false } }));

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    debug: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    isLevelEnabled: vi.fn().mockReturnValue(true),
  }),
}));

const config: USBConnectionConfig = {
  portName: 'COM3',
  manufacturer: TargetManufacturer.kohto(),
  deviceId: 'MT201',
};

describe('MT201ProtocolSession', () => {
  const originalReadableMode = process.env.USE_READABLE_MODE;

  beforeEach(() => {
    delete process.env.USE_READABLE_MODE;
  });

  afterEach(() => {
    vi.useRealTimers();
    if (originalReadableMode === undefined) {
      delete process.env.USE_READABLE_MODE;
    } else {
      process.env.USE_READABLE_MODE = originalReadableMode;
    }
  });

  it('owns the MT-201 data listener and removes only its listeners on stop', async () => {
    const port = createPort();
    const handlers = createHandlers();
    const session = createSession(port, handlers);

    await session.start();
    port.listeners.data?.(Buffer.from('R 9.7 0250 FF5F 70\n'));
    session.stop();

    expect(handlers.onShotFrame).toHaveBeenCalledWith(Buffer.from('R 9.7 0250 FF5F 70'), expect.any(Date));
    expect(port.removeListener).toHaveBeenCalledWith('data', expect.any(Function));
    expect(port.removeListener).toHaveBeenCalledWith('readable', expect.any(Function));
  });

  it('stamps every line of a chunk with the time the chunk arrived', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const port = createPort();
    const handlers = createHandlers();
    const session = createSession(port, handlers);
    await session.start();

    vi.setSystemTime(new Date('2026-01-13T12:00:00.000Z'));
    port.listeners.data?.(Buffer.from('R 9.7 0250 FF5F 70\nS10.5 00D0 FFC8 71\n'));
    vi.setSystemTime(new Date('2026-01-13T12:00:00.100Z'));
    port.listeners.data?.(Buffer.from('R10.9 0000 0000 00\n'));

    expect(handlers.onShotFrame.mock.calls.map(([, receivedAt]) => (receivedAt as Date).toISOString())).toEqual([
      '2026-01-13T12:00:00.000Z',
      '2026-01-13T12:00:00.000Z',
      '2026-01-13T12:00:00.100Z',
    ]);
  });

  it('reports discarded data without stopping the session', async () => {
    const port = createPort();
    const handlers = createHandlers();
    const session = createSession(port, handlers);
    await session.start();

    port.listeners.data?.(Buffer.alloc(2 * 1024 * 1024, 'A'));
    port.listeners.data?.(Buffer.from('R 9.7 0250 FF5F 70\n'));

    expect(handlers.onReceiveError).toHaveBeenCalledWith(expect.objectContaining({ code: 'USB_PARSE_ERROR' }));
    expect(handlers.onConnectionError).not.toHaveBeenCalled();
    expect(handlers.onShotFrame).toHaveBeenCalledWith(Buffer.from('R 9.7 0250 FF5F 70'), expect.any(Date));
  });

  it('discards a partial line when it stops', async () => {
    const port = createPort();
    const handlers = createHandlers();
    const session = createSession(port, handlers);
    await session.start();
    port.listeners.data?.(Buffer.from('R 9.7 0250'));

    session.stop();
    await session.start();
    port.listeners.data?.(Buffer.from(' FF5F 70\n'));

    expect(handlers.onShotFrame.mock.calls.map(([frame]) => (frame as Buffer).toString())).toEqual([' FF5F 70']);
  });

  it('preserves the unterminated S/R commands used by the established path', async () => {
    const port = createPort();
    const session = createSession(port, createHandlers());

    await session.start();
    await session.sendMode(Mode.sighting());
    await session.sendMode(Mode.match());

    expect(port.write.mock.calls.map((call) => call[0])).toEqual([Buffer.from('S'), Buffer.from('R')]);
  });

  it('keeps the diagnostic readable mode behind the protocol boundary', async () => {
    process.env.USE_READABLE_MODE = 'true';
    const port = createPort();
    const chunk = Buffer.from('S10.5 00D0 FFC8 71\n');
    port.read.mockReturnValueOnce(chunk).mockReturnValueOnce(null);
    const handlers = createHandlers();
    const session = createSession(port, handlers);

    await session.start();
    port.listeners.readable?.();

    expect(handlers.onShotFrame).toHaveBeenCalledWith(Buffer.from('S10.5 00D0 FFC8 71'), expect.any(Date));
    expect(port.listeners.data).toBeUndefined();
  });
});

function createHandlers() {
  return {
    onShotFrame: vi.fn<TargetProtocolHandlers['onShotFrame']>(),
    onReceiveError: vi.fn<TargetProtocolHandlers['onReceiveError']>(),
    onConnectionError: vi.fn<TargetProtocolHandlers['onConnectionError']>(),
  };
}

function createSession(port: ReturnType<typeof createPort>, handlers: TargetProtocolHandlers) {
  return new MT201ProtocolSession('MT201', port as unknown as SerialPort, config, handlers);
}

function createPort() {
  const listeners: { data?: (chunk: Buffer) => void; readable?: () => void } = {};
  return {
    listeners,
    isOpen: true,
    on: vi.fn((event: 'data' | 'readable', listener: ((chunk: Buffer) => void) | (() => void)) => {
      if (event === 'data') {
        listeners.data = listener as (chunk: Buffer) => void;
      } else {
        listeners.readable = listener as () => void;
      }
    }),
    removeListener: vi.fn(),
    read: vi.fn(),
    write: vi.fn((_data: Buffer, callback: (error?: Error | null) => void) => callback(null)),
  };
}
