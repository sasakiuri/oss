// SPDX-License-Identifier: MIT
import { Worker } from 'node:worker_threads';
import { ApiError } from './wire.mjs';

export class ArchiveMapReader {
  #active;
  #currentSource;
  #waiting = new Map();
  #closed = false;

  constructor({ deadlineMs = 5000 } = {}) {
    this.deadlineMs = deadlineMs;
  }

  async read(bytes, source = 'local') {
    if (this.#closed) throw new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE');
    if (this.#currentSource === source || this.#waiting.has(source) || this.#waiting.size >= 3)
      throw new ApiError(503, 'ARCHIVE_READER_BUSY');
    if (this.#currentSource !== undefined)
      await new Promise((resolve, reject) => this.#waiting.set(source, { resolve, reject }));
    else this.#currentSource = source;
    try {
      if (this.#closed) throw new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE');
      return await this.#decode(bytes);
    } finally {
      const next = this.#waiting.entries().next().value;
      this.#currentSource = next?.[0];
      if (next) {
        this.#waiting.delete(next[0]);
        next[1].resolve();
      }
    }
  }

  async #decode(bytes) {
    const worker = new Worker(new URL('./archive-map-worker.mjs', import.meta.url), {
      workerData: bytes,
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8 },
    });
    this.#active = worker;
    let timer;
    try {
      return await new Promise((resolve, reject) => {
        timer = setTimeout(() => resolve({ issue: 'ARCHIVE_MAP_READ_TIMEOUT' }), this.deadlineMs);
        worker.once('message', resolve);
        worker.once('error', (error) => {
          if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') resolve({ issue: 'ARCHIVE_MAP_MEMORY_LIMIT' });
          else reject(error);
        });
        worker.once('exit', () => reject(new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE')));
      });
    } finally {
      clearTimeout(timer);
      await worker.terminate();
      this.#active = undefined;
    }
  }

  close() {
    this.#closed = true;
    for (const next of this.#waiting.values()) next.reject(new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE'));
    this.#waiting.clear();
    if (this.#active) void this.#active.terminate();
  }
}
