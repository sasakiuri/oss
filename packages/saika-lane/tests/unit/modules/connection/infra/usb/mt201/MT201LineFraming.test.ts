// SPDX-License-Identifier: Apache-2.0
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { MT201LineFraming } from '@/main/modules/connection/infra/usb/mt201/MT201LineFraming';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    isLevelEnabled: vi.fn().mockReturnValue(false),
  }),
}));

const start = new Date('2026-01-13T12:00:00.000Z').getTime();
const at = (ms: number): Date => new Date(start + ms);
const text = (frames: Buffer[]): string[] => frames.map((frame) => frame.toString('utf-8'));

describe('MT201LineFraming', () => {
  let framing: MT201LineFraming;

  beforeEach(() => {
    framing = new MT201LineFraming('KOHTO');
  });

  describe('push()', () => {
    it('should parse valid MT201 data', () => {
      // MT201 format: "R 9.7 0250 FF5F 70\n"
      expect(text(framing.push(Buffer.from('R 9.7 0250 FF5F 70\n', 'utf-8'), at(0)))).toEqual(['R 9.7 0250 FF5F 70']);
    });

    it('should parse multiple MT201 data', () => {
      const frames = framing.push(Buffer.from('R 9.7 0250 FF5F 70\nS10.5 00D0 FFC8 71\n', 'utf-8'), at(0));

      expect(text(frames)).toEqual(['R 9.7 0250 FF5F 70', 'S10.5 00D0 FFC8 71']);
    });

    it('should retain incomplete data in the buffer', () => {
      // No newline (incomplete)
      expect(framing.push(Buffer.from('R 9.7 0250', 'utf-8'), at(0))).toHaveLength(0);

      // Send continuation
      expect(text(framing.push(Buffer.from(' FF5F 70\n', 'utf-8'), at(10)))).toEqual(['R 9.7 0250 FF5F 70']);
    });

    it('should skip empty lines', () => {
      const frames = framing.push(Buffer.from('R 9.7 0250 FF5F 70\n\n\nS10.5 00D0 FFC8 71\n', 'utf-8'), at(0));

      expect(frames).toHaveLength(2);
    });

    it('should not throw an error when passing an empty Buffer', () => {
      expect(framing.push(Buffer.from(''), at(0))).toHaveLength(0);
    });
  });

  describe('Buffering logic', () => {
    it('should receive partial data across multiple chunks', () => {
      // Simulate receiving one character at a time
      const message = 'R 9.7 0250 FF5F 70\n';
      for (let i = 0; i < message.length - 1; i++) {
        expect(framing.push(Buffer.from(message[i]!), at(i))).toHaveLength(0); // No result until the final newline
      }

      // Becomes a complete message with the final newline
      expect(text(framing.push(Buffer.from(message[message.length - 1]!), at(message.length)))).toEqual([
        'R 9.7 0250 FF5F 70',
      ]);
    });

    it('should correctly concatenate the buffer', () => {
      framing.push(Buffer.from('R '), at(0));
      framing.push(Buffer.from('9.7'), at(10));
      framing.push(Buffer.from(' '), at(20));
      framing.push(Buffer.from('0250'), at(30));
      framing.push(Buffer.from(' FF5F'), at(40));

      expect(text(framing.push(Buffer.from(' 70\n'), at(50)))).toEqual(['R 9.7 0250 FF5F 70']);
    });

    it('should leave the remainder in the buffer after extracting a complete message', () => {
      // 1 complete message + incomplete message
      expect(text(framing.push(Buffer.from('R 9.7 0250 FF5F 70\nS10.5 '), at(0)))).toEqual(['R 9.7 0250 FF5F 70']);

      // Receive the rest in the next chunk
      expect(text(framing.push(Buffer.from('00D0 FFC8 71\n'), at(10)))).toEqual(['S10.5 00D0 FFC8 71']);
    });
  });

  describe('clear()', () => {
    it('should clear the buffer', () => {
      // Accumulate incomplete data in the buffer
      framing.push(Buffer.from('R 9.7 0250'), at(0));

      framing.clear();

      // Next data is treated as a new message
      expect(text(framing.push(Buffer.from(' FF5F 70\n'), at(10)))).toEqual([' FF5F 70']);
    });

    it('should correctly parse new messages after buffer clear', () => {
      framing.push(Buffer.from('R 9.7 '), at(0));

      framing.clear();

      expect(text(framing.push(Buffer.from('S10.5 00D0 FFC8 71\n'), at(10)))).toEqual(['S10.5 00D0 FFC8 71']);
    });
  });

  describe('Timeout handling', () => {
    it('should clear the buffer on timeout', () => {
      framing.push(Buffer.from('R 9.7 0250'), at(0));

      // 1 second elapsed (timeout): new data is treated as an independent message
      expect(text(framing.push(Buffer.from(' FF5F 70\n'), at(1000)))).toEqual([' FF5F 70']);
    });

    it('should retain data before timeout', () => {
      framing.push(Buffer.from('R 9.7 0250'), at(0));

      // 500ms elapsed (before timeout)
      expect(text(framing.push(Buffer.from(' FF5F 70\n'), at(500)))).toEqual(['R 9.7 0250 FF5F 70']);
    });

    it('should reset the timeout timer on each data reception', () => {
      framing.push(Buffer.from('R 9.7'), at(0));
      // Second chunk after 500ms (timer reset)
      framing.push(Buffer.from(' 0250'), at(500));

      // Another 900ms elapsed (total 1400ms, but 900ms since last data)
      expect(text(framing.push(Buffer.from(' FF5F 70\n'), at(1400)))).toEqual(['R 9.7 0250 FF5F 70']);
    });
  });

  describe('Buffer size limit', () => {
    it('should keep exactly one MiB of unterminated data', () => {
      expect(framing.push(Buffer.alloc(1024 * 1024, 'A'), at(0))).toEqual([]);
    });

    it('should throw an error when buffer size limit is exceeded with a very large buffer (memory attack)', () => {
      // 2MB huge buffer (no newline, exceeds 1MB limit)
      expect(() => framing.push(Buffer.alloc(2 * 1024 * 1024, 'A'), at(0))).toThrow(
        expect.objectContaining({
          code: 'USB_PARSE_ERROR',
          metadata: { manufacturer: 'KOHTO', reason: 'Buffer exceeded maximum size (1048576 bytes)' },
        }),
      );

      // The discarded data does not reach the next record
      expect(text(framing.push(Buffer.from('R 9.7 0250 FF5F 70\n'), at(10)))).toEqual(['R 9.7 0250 FF5F 70']);
    });
  });
});
