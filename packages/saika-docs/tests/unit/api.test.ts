// SPDX-License-Identifier: Apache-2.0
// @vitest-environment node

import { describe, expect, it, vi } from 'vitest';

import { ApiError, readLimitedBody } from '@/shared/api/http';

describe('HTTP body boundary', () => {
  it('caps UTF-8 bytes, cancels oversized streams and reads an absent body as empty', async () => {
    const cancel = vi.fn();
    const bytes = new TextEncoder().encode('日本語');
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(bytes);
      },
      cancel,
    });
    await expect(readLimitedBody(stream, 8)).rejects.toMatchObject({ status: 413 });
    expect(cancel).toHaveBeenCalledOnce();
    await expect(readLimitedBody(null)).resolves.toEqual(new Uint8Array());
  });
});

describe('HTTP error and cancellation contracts', () => {
  it('preserves typed errors', () => {
    const error = new ApiError(400, 'Bad request');
    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: 'ApiError', status: 400, message: 'Bad request', code: 'request_failed' });
  });

  it('assembles chunks exactly at the byte limit and always releases the reader', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array([1, 2]));
        controller.enqueue(new Uint8Array([3]));
        controller.close();
      },
    });
    const signal = new AbortController().signal;
    const add = vi.spyOn(signal, 'addEventListener');
    const remove = vi.spyOn(signal, 'removeEventListener');
    await expect(readLimitedBody(stream, 3, signal)).resolves.toEqual(new Uint8Array([1, 2, 3]));
    expect(stream.locked).toBe(false);
    expect(add).toHaveBeenCalledWith('abort', expect.any(Function), { once: true });
    expect(remove).toHaveBeenCalledWith('abort', add.mock.calls[0]![1]);
    const oversized = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(1_000_001));
      },
    });
    await expect(readLimitedBody(oversized)).rejects.toMatchObject({
      status: 413,
      message: 'The request or response is too large.',
      code: 'body_too_large',
    });
    expect(oversized.locked).toBe(false);
  });

  it('cancels a pending read with the caller reason and rejects already aborted requests', async () => {
    const cancel = vi.fn();
    const controller = new AbortController();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const result = readLimitedBody(stream, 100, controller.signal);
    const reason = new Error('navigation');
    controller.abort(reason);
    await expect(result).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
    expect(stream.locked).toBe(false);
    await expect(readLimitedBody(new ReadableStream(), 100, controller.signal)).rejects.toBe(reason);
  });

  it('keeps the size error when the underlying stream rejects cancellation', async () => {
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2));
      },
      cancel() {
        throw new Error('transport already closed');
      },
    });
    await expect(readLimitedBody(stream, 1)).rejects.toMatchObject({ status: 413, code: 'body_too_large' });
    expect(stream.locked).toBe(false);
  });

  it('does not wait for transport cleanup to reject an oversized body', async () => {
    const cleanup = Promise.withResolvers<void>();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new Uint8Array(2));
      },
      cancel: () => cleanup.promise,
    });
    try {
      const result = readLimitedBody(stream, 1);
      await expect(Promise.race([result, new Promise<void>((resolve) => setImmediate(resolve))])).rejects.toMatchObject(
        {
          status: 413,
        },
      );
      expect(stream.locked).toBe(false);
    } finally {
      cleanup.resolve();
    }
  });

  it('preserves the abort reason without leaking a rejected transport cancellation', async () => {
    const cancel = vi.fn().mockRejectedValue(new Error('transport already closed'));
    const controller = new AbortController();
    const stream = new ReadableStream<Uint8Array>({ cancel });
    const result = readLimitedBody(stream, 10, controller.signal);
    const reason = new Error('timeout');
    controller.abort(reason);
    await expect(result).rejects.toBe(reason);
    expect(cancel).toHaveBeenCalledExactlyOnceWith(reason);
    expect(stream.locked).toBe(false);
  });
});
