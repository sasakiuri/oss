// SPDX-License-Identifier: Apache-2.0
export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly code = 'request_failed',
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

export async function readLimitedBody(
  body: ReadableStream<Uint8Array> | null,
  limit = 1_000_000,
  signal?: AbortSignal,
): Promise<Uint8Array> {
  if (!body) return new Uint8Array();
  const reader = body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const cancel = (reason?: unknown) => {
    // Transport cleanup can stall or fail. Preserve the caller's abort reason or the size error.
    void reader.cancel(reason).catch(() => undefined);
  };
  const abort = () => cancel(signal?.reason);
  signal?.addEventListener('abort', abort, { once: true });
  try {
    signal?.throwIfAborted();
    while (true) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        cancel();
        throw new ApiError(413, 'The request or response is too large.', 'body_too_large');
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal?.removeEventListener('abort', abort);
    reader.releaseLock();
  }
}
