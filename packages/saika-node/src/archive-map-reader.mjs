// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { Worker } from 'node:worker_threads';

import { ApiError } from './wire.mjs';

export class ArchiveMapReader {
  #worker;
  #currentSource;
  #waiting = new Map();
  #closed = false;

  constructor({ deadlineMs = 5000 } = {}) {
    this.deadlineMs = deadlineMs;
  }

  read(bytes, source = 'local') {
    return this.readSource(source, () => ({ bytes }));
  }

  async readSource(source, load) {
    if (this.#closed) throw new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE');
    if (this.#currentSource === source || this.#waiting.has(source) || this.#waiting.size >= 3)
      throw new ApiError(503, 'ARCHIVE_READER_BUSY');
    if (this.#currentSource !== undefined)
      await new Promise((resolve, reject) => this.#waiting.set(source, { resolve, reject }));
    else this.#currentSource = source;
    try {
      if (this.#closed) throw new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE');
      const input = load();
      if (input.issue) return input;
      const decoded = await this.#decode(input.bytes);
      if (decoded.unassigned && input.verifyMember) await input.verifyMember();
      if (!decoded.issue && input.verifyIndex) await input.verifyIndex();
      if (this.#closed) throw new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE');
      return decoded;
    } finally {
      const next = this.#waiting.entries().next().value;
      this.#currentSource = next?.[0];
      if (next) {
        this.#waiting.delete(next[0]);
        next[1].resolve();
      }
    }
  }

  #openWorker() {
    const worker = new Worker(new URL('./archive-map-worker.mjs', import.meta.url), {
      resourceLimits: { maxOldGenerationSizeMb: 64, maxYoungGenerationSizeMb: 8 },
    });
    const forget = () => {
      if (this.#worker === worker) this.#worker = undefined;
    };
    worker.once('exit', forget);
    worker.on('error', forget);
    this.#worker = worker;
    return worker;
  }

  async #decode(bytes) {
    const worker = this.#worker ?? this.#openWorker();
    const reply = Promise.withResolvers();
    let received = false;
    const receive = (result) => {
      received = true;
      reply.resolve(result);
    };
    const failed = (error) => {
      if (error.code === 'ERR_WORKER_OUT_OF_MEMORY') reply.resolve({ issue: 'ARCHIVE_MAP_MEMORY_LIMIT' });
      else reply.reject(error);
    };
    const exited = () => reply.reject(new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE'));
    const timer = setTimeout(() => reply.resolve({ issue: 'ARCHIVE_MAP_READ_TIMEOUT' }), this.deadlineMs);
    worker.once('message', receive);
    worker.once('error', failed);
    worker.once('exit', exited);
    worker.ref();
    try {
      worker.postMessage(bytes);
      return await reply.promise;
    } finally {
      clearTimeout(timer);
      worker.off('message', receive);
      worker.off('error', failed);
      worker.off('exit', exited);
      if (received && !this.#closed) worker.unref();
      else {
        if (this.#worker === worker) this.#worker = undefined;
        await worker.terminate();
      }
    }
  }

  close() {
    this.#closed = true;
    for (const next of this.#waiting.values()) next.reject(new ApiError(503, 'ARCHIVE_READER_UNAVAILABLE'));
    this.#waiting.clear();
    if (this.#worker) void this.#worker.terminate();
  }
}
