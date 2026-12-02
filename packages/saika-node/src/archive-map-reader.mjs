// SPDX-License-Identifier: MIT
import { Worker } from 'node:worker_threads';
import { ApiError } from './wire.mjs';

export class ArchiveMapReader {
  #active;

  constructor({ deadlineMs = 5000 } = {}) {
    this.deadlineMs = deadlineMs;
  }

  async read(bytes) {
    if (this.#active) throw new ApiError(503, 'ARCHIVE_READER_BUSY');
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
    if (this.#active) void this.#active.terminate();
  }
}
