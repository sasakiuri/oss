// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import {
  BPT216ProtocolSession,
  type BPT216SerialPort,
} from '@/main/modules/connection/infra/usb/bpt216/BPT216ProtocolSession';

class FakePort implements BPT216SerialPort {
  private listener: ((chunk: Buffer) => void) | null = null;

  on(_event: 'data', listener: (chunk: Buffer) => void): void {
    this.listener = listener;
  }

  removeListener(_event: 'data', listener: (chunk: Buffer) => void): void {
    if (this.listener === listener) this.listener = null;
  }

  emit(chunk: string): void {
    this.listener?.(Buffer.from(chunk));
  }
}

describe('BPT216ProtocolSession', () => {
  it('timestamps T and P frames when their delimiter arrives, before any callbacks run', () => {
    const port = new FakePort();
    let now = 1000;
    const receipts: number[] = [];
    const session = new BPT216ProtocolSession(port, {
      clock: { now: () => new Date(now) },
      maxFrameBytes: 24,
      onWarning: () => {
        now += 10;
      },
      onFrame: (_frame, receivedAt) => {
        receipts.push(receivedAt.getTime());
        // Conversion takes time. Each consumer also owns its Date.
        now += 50;
        receivedAt.setTime(0);
      },
    });
    session.start();

    port.emit('9.7,1,2,0,0,T\r');
    now = 2000;
    port.emit('\nP 6.9 FAC3 F474 4F\n9.8,1,2,');
    now = 3000;
    port.emit('0,0,T\n');
    now = 4000;
    port.emit('x'.repeat(25) + '\nP 8.4 FF1F 07F6 50\n');

    expect(receipts).toEqual([2000, 2000, 3000, 4000]);
  });

  it('buffers split input and forwards only complete T frames', () => {
    const port = new FakePort();
    const onFrame = vi.fn();
    const receivedAt = new Date('2026-08-14T00:00:00.000Z');
    const session = new BPT216ProtocolSession(port, { onFrame, clock: { now: () => receivedAt } });
    session.start();

    port.emit('0.0,0,0,0,0,R\r\n0.0,10,20,0,0,B\n10.90,12');
    expect(onFrame).not.toHaveBeenCalled();
    port.emit('3,-456,0,0,T\r\n');

    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(onFrame).toHaveBeenCalledWith(Buffer.from('10.90,123,-456,0,0,T'), receivedAt);
  });

  it('ignores status, unknown, blank, and malformed non-shot lines', () => {
    const port = new FakePort();
    const onFrame = vi.fn();
    const session = new BPT216ProtocolSession(port, { onFrame });
    session.start();

    port.emit('\n0.0,9999,0,0,0,R,2.01\nmalformed\n0,0,0,0,0,X\n');

    expect(onFrame).not.toHaveBeenCalled();
  });

  it('trims CR and surrounding ASCII whitespace', () => {
    const port = new FakePort();
    const onFrame = vi.fn();
    const session = new BPT216ProtocolSession(port, { onFrame });
    session.start();

    port.emit('  9.70,0,0,0,0,T  \r\n');

    expect(onFrame).toHaveBeenCalledWith(Buffer.from('9.70,0,0,0,0,T'), expect.any(Date));
  });

  it('forwards split BPT-216 RS-232C pistol frames and ignores MT-201 frames', () => {
    const port = new FakePort();
    const onFrame = vi.fn();
    const receivedAt = new Date('2026-08-22T01:10:00.000Z');
    const session = new BPT216ProtocolSession(port, { onFrame, clock: { now: () => receivedAt } });
    session.start();

    port.emit('P 6.9 FAC3');
    port.emit(' F474 4F \n\rR 9.2 00C3 FCF8 3F\r\nP 8.4 FF1F 07F6 50 \n\r');

    expect(onFrame).toHaveBeenCalledTimes(2);
    expect(onFrame).toHaveBeenNthCalledWith(1, Buffer.from('P 6.9 FAC3 F474 4F'), receivedAt);
    expect(onFrame).toHaveBeenNthCalledWith(2, Buffer.from('P 8.4 FF1F 07F6 50'), receivedAt);
  });

  it('discards an unterminated oversized line through its delimiter before resuming', () => {
    const port = new FakePort();
    const onFrame = vi.fn();
    const onWarning = vi.fn();
    const session = new BPT216ProtocolSession(port, { onFrame, onWarning, maxFrameBytes: 24 });
    session.start();

    port.emit('x'.repeat(25));
    port.emit('9.7,0,0,0,0,T\n9.8,0,0,0,0,T\n');

    expect(onWarning).toHaveBeenCalledWith('FRAME_TOO_LONG');
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(onFrame).toHaveBeenCalledWith(Buffer.from('9.8,0,0,0,0,T'), expect.any(Date));
  });

  it('rejects a complete oversized line before trimming surrounding whitespace', () => {
    const port = new FakePort();
    const onFrame = vi.fn();
    const onWarning = vi.fn();
    const session = new BPT216ProtocolSession(port, { onFrame, onWarning, maxFrameBytes: 24 });
    session.start();

    port.emit(`${' '.repeat(25)}9.7,0,0,0,0,T\n9.8,0,0,0,0,T\n`);

    expect(onWarning).toHaveBeenCalledTimes(1);
    expect(onWarning).toHaveBeenCalledWith('FRAME_TOO_LONG');
    expect(onFrame).toHaveBeenCalledTimes(1);
    expect(onFrame).toHaveBeenCalledWith(Buffer.from('9.8,0,0,0,0,T'), expect.any(Date));
  });

  it('removes its listener and clears partial data when stopped', () => {
    const port = new FakePort();
    const onFrame = vi.fn();
    const session = new BPT216ProtocolSession(port, { onFrame });
    session.start();
    port.emit('9.7,0,');
    session.stop();
    port.emit('0,0,0,T\n');

    expect(onFrame).not.toHaveBeenCalled();
  });
});
