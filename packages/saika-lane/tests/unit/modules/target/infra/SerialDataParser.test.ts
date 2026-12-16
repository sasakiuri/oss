// SPDX-License-Identifier: MIT
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import { SerialDataParser } from '@/main/modules/target/infra/SerialDataParser';

vi.mock('@/main/shared-infra/logging/createLogger', () => ({
  getLogger: () => ({
    error: vi.fn(),
    warn: vi.fn(),
    info: vi.fn(),
    debug: vi.fn(),
    isLevelEnabled: vi.fn().mockReturnValue(false),
  }),
}));

describe('SerialDataParser', () => {
  let parser: SerialDataParser;

  beforeEach(() => {
    parser = new SerialDataParser(SerialDataParser.defaultParsers());
    vi.clearAllMocks();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('parse() - KOHTO format (MT201)', () => {
    it('should parse valid MT201 data', () => {
      const manufacturer = TargetManufacturer.kohto();
      const parser = new SerialDataParser(SerialDataParser.defaultParsers());

      // MT201 format: "R 9.7 0250 FF5F 70\n"
      const chunk = Buffer.from('R 9.7 0250 FF5F 70\n', 'utf-8');
      const results = parser.parse(chunk, manufacturer);

      expect(results).toHaveLength(1);
      expect(results[0]!.raw.toString('utf-8')).toBe('R 9.7 0250 FF5F 70');
      expect(results[0]!.manufacturer.equals(manufacturer)).toBe(true);
      expect(results[0]!.timestamp).toBeInstanceOf(Date);
    });

    it('should parse multiple MT201 data', () => {
      const manufacturer = TargetManufacturer.kohto();
      const parser = new SerialDataParser(SerialDataParser.defaultParsers());

      const chunk = Buffer.from('R 9.7 0250 FF5F 70\nS10.5 00D0 FFC8 71\n', 'utf-8');
      const results = parser.parse(chunk, manufacturer);

      expect(results).toHaveLength(2);
      expect(results[0]!.raw.toString('utf-8')).toBe('R 9.7 0250 FF5F 70');
      expect(results[1]!.raw.toString('utf-8')).toBe('S10.5 00D0 FFC8 71');
    });

    it('should retain incomplete data in the buffer', () => {
      const manufacturer = TargetManufacturer.kohto();
      const parser = new SerialDataParser(SerialDataParser.defaultParsers());

      // No newline (incomplete)
      const chunk1 = Buffer.from('R 9.7 0250', 'utf-8');
      const results1 = parser.parse(chunk1, manufacturer);

      expect(results1).toHaveLength(0);

      // Send continuation
      const chunk2 = Buffer.from(' FF5F 70\n', 'utf-8');
      const results2 = parser.parse(chunk2, manufacturer);

      expect(results2).toHaveLength(1);
      expect(results2[0]!.raw.toString('utf-8')).toBe('R 9.7 0250 FF5F 70');
    });

    it('should skip empty lines', () => {
      const manufacturer = TargetManufacturer.kohto();
      const parser = new SerialDataParser(SerialDataParser.defaultParsers());

      const chunk = Buffer.from('R 9.7 0250 FF5F 70\n\n\nS10.5 00D0 FFC8 71\n', 'utf-8');
      const results = parser.parse(chunk, manufacturer);

      expect(results).toHaveLength(2);
    });
  });

  describe('Buffering logic', () => {
    it('should receive partial data across multiple chunks', () => {
      const manufacturer = TargetManufacturer.kohto();

      // Simulate receiving one character at a time
      const message = 'R 9.7 0250 FF5F 70\n';
      for (let i = 0; i < message.length - 1; i++) {
        const chunk = Buffer.from(message[i]!);
        const results = parser.parse(chunk, manufacturer);
        expect(results).toHaveLength(0); // No result until the final newline
      }

      // Becomes a complete message with the final newline
      const lastChunk = Buffer.from(message[message.length - 1]!);
      const results = parser.parse(lastChunk, manufacturer);
      expect(results).toHaveLength(1);
      expect(results[0]!.raw.toString()).toBe('R 9.7 0250 FF5F 70');
    });

    it('should correctly concatenate the buffer', () => {
      const manufacturer = TargetManufacturer.kohto();

      parser.parse(Buffer.from('R '), manufacturer);
      parser.parse(Buffer.from('9.7'), manufacturer);
      parser.parse(Buffer.from(' '), manufacturer);
      parser.parse(Buffer.from('0250'), manufacturer);
      parser.parse(Buffer.from(' FF5F'), manufacturer);
      const results = parser.parse(Buffer.from(' 70\n'), manufacturer);

      expect(results).toHaveLength(1);
      expect(results[0]!.raw.toString()).toBe('R 9.7 0250 FF5F 70');
    });

    it('should leave the remainder in the buffer after extracting a complete message', () => {
      const manufacturer = TargetManufacturer.kohto();

      // 1 complete message + incomplete message
      const buffer = Buffer.from('R 9.7 0250 FF5F 70\nS10.5 ');
      const results = parser.parse(buffer, manufacturer);

      expect(results).toHaveLength(1);
      expect(results[0]!.raw.toString()).toBe('R 9.7 0250 FF5F 70');

      // Receive the rest in the next chunk
      const chunk2 = Buffer.from('00D0 FFC8 71\n');
      const results2 = parser.parse(chunk2, manufacturer);
      expect(results2).toHaveLength(1);
      expect(results2[0]!.raw.toString()).toBe('S10.5 00D0 FFC8 71');
    });
  });

  describe('clearBuffer()', () => {
    it('should clear the buffer', () => {
      const manufacturer = TargetManufacturer.kohto();

      // Accumulate incomplete data in the buffer
      parser.parse(Buffer.from('R 9.7 0250'), manufacturer);

      // Clear the buffer
      parser.clearBuffer();

      // Next data is treated as a new message
      const results = parser.parse(Buffer.from(' FF5F 70\n'), manufacturer);
      expect(results.map((result) => result.raw.toString())).toEqual([' FF5F 70']);
    });

    it('should correctly parse new messages after buffer clear', () => {
      const manufacturer = TargetManufacturer.kohto();

      // Incomplete data
      parser.parse(Buffer.from('R 9.7 '), manufacturer);

      // Buffer clear
      parser.clearBuffer();

      // New complete message
      const results = parser.parse(Buffer.from('S10.5 00D0 FFC8 71\n'), manufacturer);
      expect(results).toHaveLength(1);
      expect(results[0]!.raw.toString()).toBe('S10.5 00D0 FFC8 71');
    });
  });

  describe('Timeout handling', () => {
    it('should clear the buffer on timeout', () => {
      vi.useFakeTimers();
      const manufacturer = TargetManufacturer.kohto();

      // Accumulate incomplete data in the buffer
      parser.parse(Buffer.from('R 9.7 0250'), manufacturer);

      // 1 second elapsed (timeout)
      vi.advanceTimersByTime(1000);

      // New data after timeout is treated as an independent message
      const results = parser.parse(Buffer.from(' FF5F 70\n'), manufacturer);
      expect(results.map((result) => result.raw.toString())).toEqual([' FF5F 70']);

      vi.useRealTimers();
    });

    it('should retain data before timeout', () => {
      vi.useFakeTimers();
      const manufacturer = TargetManufacturer.kohto();

      // Accumulate incomplete data in the buffer
      parser.parse(Buffer.from('R 9.7 0250'), manufacturer);

      // 500ms elapsed (before timeout)
      vi.advanceTimersByTime(500);

      // Buffer is retained because timeout has not occurred
      const results = parser.parse(Buffer.from(' FF5F 70\n'), manufacturer);
      expect(results).toHaveLength(1);
      expect(results[0]!.raw.toString()).toBe('R 9.7 0250 FF5F 70');

      vi.useRealTimers();
    });

    it('should reset the timeout timer on each data reception', () => {
      vi.useFakeTimers();
      const manufacturer = TargetManufacturer.kohto();

      // First chunk
      parser.parse(Buffer.from('R 9.7'), manufacturer);

      // 500ms elapsed
      vi.advanceTimersByTime(500);

      // Second chunk (timer reset)
      parser.parse(Buffer.from(' 0250'), manufacturer);

      // Another 900ms elapsed (total 1400ms, but 900ms since last data)
      vi.advanceTimersByTime(900);

      // Timer was reset, so data is retained
      const results = parser.parse(Buffer.from(' FF5F 70\n'), manufacturer);
      expect(results).toHaveLength(1);
      expect(results[0]!.raw.toString()).toBe('R 9.7 0250 FF5F 70');

      vi.useRealTimers();
    });
  });

  describe('Error cases', () => {
    it('should throw an error for an unsupported manufacturer', () => {
      const buffer = Buffer.from('test\n');

      const unknownManufacturer = {
        value: 'UNKNOWN',
        displayName: 'Unknown',
        equals: (other: any) => other.value === 'UNKNOWN',
      } as TargetManufacturer;

      expect(() => parser.parse(buffer, unknownManufacturer)).toThrow();
    });

    it('should throw an error when buffer size limit is exceeded with a very large buffer (memory attack)', () => {
      const manufacturer = TargetManufacturer.kohto();

      // 2MB huge buffer (no newline, exceeds 1MB limit)
      const largeBuffer = Buffer.alloc(2 * 1024 * 1024, 'A');

      expect(() => parser.parse(largeBuffer, manufacturer)).toThrow();
    });
  });

  describe('Immutability', () => {
    it('should not allow modification of the returned RawData array', () => {
      const buffer = Buffer.from('R 9.7 0250 FF5F 70\n');
      const manufacturer = TargetManufacturer.kohto();

      const results = parser.parse(buffer, manufacturer);

      // Check if the array is frozen
      expect(Object.isFrozen(results)).toBe(true);
    });

    it('should not allow modification of the RawData object itself', () => {
      const buffer = Buffer.from('R 9.7 0250 FF5F 70\n');
      const manufacturer = TargetManufacturer.kohto();

      const results = parser.parse(buffer, manufacturer);
      const rawData = results[0];

      // Check if the object is frozen
      expect(Object.isFrozen(rawData)).toBe(true);
    });
  });

  describe('Timestamp accuracy', () => {
    it('should set individual timestamps for each message', () => {
      vi.useFakeTimers();
      const manufacturer = TargetManufacturer.kohto();

      // First message
      const time1 = new Date('2026-01-13T12:00:00.000Z');
      vi.setSystemTime(time1);
      const results1 = parser.parse(Buffer.from('R 9.7 0250 FF5F 70\n'), manufacturer);

      // Second message after 100ms
      vi.advanceTimersByTime(100);
      const results2 = parser.parse(Buffer.from('S10.5 00D0 FFC8 71\n'), manufacturer);

      // Verify that timestamps differ
      expect(results1[0]!.timestamp.getTime()).toBe(time1.getTime());
      expect(results2[0]!.timestamp.getTime()).toBe(time1.getTime() + 100);

      vi.useRealTimers();
    });

    it('should have the same timestamp for multiple messages received simultaneously', () => {
      const manufacturer = TargetManufacturer.kohto();

      const buffer = Buffer.from('R 9.7 0250 FF5F 70\nS10.5 00D0 FFC8 71\n');
      const results = parser.parse(buffer, manufacturer);

      // Messages received in the same parse call have the same timestamp
      expect(results[1]!.timestamp.getTime()).toBe(results[0]!.timestamp.getTime());
    });
  });
});
