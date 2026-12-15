import assert from 'node:assert/strict';
import { describe, it, expect } from 'vitest';
import { ParseResult, createParseError } from '@/main/modules/results/domain/ParseResult';

describe('ParseResult', () => {
  describe('ok', () => {
    it('should create success result', () => {
      const result = ParseResult.ok(42);
      expect(result.success).toBe(true);
      assert.ok(result.success);

      expect(result.data).toBe(42);
    });
  });

  describe('err', () => {
    it('should create error result', () => {
      const error = new Error('test error');
      const result = ParseResult.err(error);
      expect(result.success).toBe(false);
      assert.ok(!result.success);

      expect(result.error).toBe(error);
    });
  });
});

describe('createParseError', () => {
  it('should create parse error with code and message', () => {
    const error = createParseError('TEST_001', 'Test error message');
    expect(error.code).toBe('TEST_001');
    expect(error.message).toBe('Test error message');
    expect(error.context).toBeUndefined();
  });

  it('should create parse error with context', () => {
    const error = createParseError('TEST_001', 'Test error message', {
      field: 'test',
      value: 42,
    });
    expect(error.code).toBe('TEST_001');
    expect(error.message).toBe('Test error message');
    expect(error.context).toEqual({ field: 'test', value: 42 });
  });
});
