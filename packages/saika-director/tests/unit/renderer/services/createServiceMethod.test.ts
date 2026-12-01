import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createServiceMethod } from '@/renderer/services/createServiceMethod';
import type { Logger } from '@/shared/logging';

describe('createServiceMethod', () => {
  let mockLogger: Logger;

  beforeEach(() => {
    mockLogger = {
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      logError: vi.fn(),
      userAction: vi.fn(),
      startTimer: vi.fn(),
    } as unknown as Logger;
  });

  describe('successful calls', () => {
    it('calls fn and returns its result', async () => {
      const fn = vi.fn().mockResolvedValue('success');
      const wrapped = createServiceMethod(mockLogger, 'testAction', fn);

      const result = await wrapped();

      expect(fn).toHaveBeenCalledOnce();
      expect(result).toBe('success');
    });

    it('returns an object from fn unchanged', async () => {
      const expected = { id: 1, name: 'test' };
      const fn = vi.fn().mockResolvedValue(expected);
      const wrapped = createServiceMethod(mockLogger, 'fetchData', fn);

      const result = await wrapped();

      expect(result).toEqual(expected);
    });

    it('does not log a successful call', async () => {
      const fn = vi.fn().mockResolvedValue('ok');
      const wrapped = createServiceMethod(mockLogger, 'testAction', fn);

      await wrapped();

      expect(mockLogger.error).not.toHaveBeenCalled();
    });
  });

  describe('argument forwarding', () => {
    it('passes one argument to fn unchanged', async () => {
      const fn = vi.fn().mockResolvedValue(undefined);
      const wrapped = createServiceMethod(mockLogger, 'singleArg', fn);

      await wrapped('hello');

      expect(fn).toHaveBeenCalledWith('hello');
    });

    it('passes multiple arguments to fn unchanged', async () => {
      const fn = vi.fn().mockResolvedValue(undefined);
      const wrapped = createServiceMethod(mockLogger, 'multiArgs', fn);

      await wrapped('arg1', 42, true);

      expect(fn).toHaveBeenCalledWith('arg1', 42, true);
    });

    it('calls fn without arguments', async () => {
      const fn = vi.fn().mockResolvedValue('no-args');
      const wrapped = createServiceMethod(mockLogger, 'noArgs', fn);

      const result = await wrapped();

      expect(fn).toHaveBeenCalledWith();
      expect(result).toBe('no-args');
    });

    it('passes an object argument to fn unchanged', async () => {
      const payload = { id: 'abc', data: [1, 2, 3] };
      const fn = vi.fn().mockResolvedValue(undefined);
      const wrapped = createServiceMethod(mockLogger, 'objectArg', fn);

      await wrapped(payload);

      expect(fn).toHaveBeenCalledWith(payload);
    });
  });

  describe('error handling', () => {
    it('logs the operation when fn throws', async () => {
      const error = new Error('something went wrong');
      const fn = vi.fn().mockRejectedValue(error);
      const wrapped = createServiceMethod(mockLogger, 'failingAction', fn);

      await expect(wrapped()).rejects.toThrow('something went wrong');
      expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith('failingAction failed');
    });

    it('rethrows an error from fn', async () => {
      const error = new Error('original error');
      const fn = vi.fn().mockRejectedValue(error);
      const wrapped = createServiceMethod(mockLogger, 'failingAction', fn);

      await expect(wrapped()).rejects.toThrow(error);
    });

    it('rethrows the original error object', async () => {
      expect.assertions(1);
      const error = new Error('identity check');
      const fn = vi.fn().mockRejectedValue(error);
      const wrapped = createServiceMethod(mockLogger, 'failingAction', fn);

      try {
        await wrapped();
        expect.unreachable('Expected an error to be thrown');
      } catch (caught) {
        expect(caught).toBe(error);
      }
    });

    it.each([new Error('Private office note'), 'Private office note'])(
      'keeps error details and arguments out of the diagnostic while forwarding the rejection',
      async (rejection) => {
        const wrapped = createServiceMethod(mockLogger, 'prepareFiling', vi.fn().mockRejectedValue(rejection));
        await expect(wrapped({ statement: 'Private submission' })).rejects.toBe(rejection);
        expect(mockLogger.error).toHaveBeenCalledExactlyOnceWith('prepareFiling failed');
        expect(mockLogger.logError).not.toHaveBeenCalled();
      },
    );
  });
});
