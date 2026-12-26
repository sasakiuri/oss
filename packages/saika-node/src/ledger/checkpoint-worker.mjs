// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { Worker } from 'node:worker_threads';

/**
 * Checkpoints the receipt ledger's write-ahead log from a background thread (office-checkpoint.mjs) while filing
 * is quiet, so a venue's clerks do not wait for checkpoint I/O.
 */
export class CheckpointWorker {
  /** Shared with the worker: [last busy instant, filing count, closed flag]. */
  #state = new BigInt64Array(new SharedArrayBuffer(3 * BigInt64Array.BYTES_PER_ELEMENT));
  #worker;
  #filingBucket = -1;
  #bucketCount = 0;

  /**
   * @param {import('node:sqlite').DatabaseSync} db The writer's connection.
   * @param {{ database: string, nodeId: string }} ledger
   */
  constructor(db, { database, nodeId }) {
    const pageBytes = /** @type {{ page_size: number }} */ (db.prepare('PRAGMA page_size').get()).page_size;
    this.#worker = new Worker(new URL('../office-checkpoint.mjs', import.meta.url), {
      workerData: { database, nodeId, state: this.#state.buffer },
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: 8, maxYoungGenerationSizeMb: 1, stackSizeMb: 1 },
    });
    this.#worker.once('error', (error) => {
      console.error('Receipt ledger checkpoint:', error.message);
      if (db.isOpen) db.exec('PRAGMA wal_autocheckpoint=1000');
    });
    this.#worker.unref();
    // SQLite still checkpoints in the writer if the background reader falls behind.
    db.exec('PRAGMA wal_autocheckpoint=' + Math.ceil((256 * 1024 * 1024) / pageBytes));
  }

  /** Counts a queued filing. More than 20 filings in a 250 ms window mark the ledger busy. */
  noteFiling() {
    const now = Math.trunc(performance.now());
    const bucket = Math.floor(now / 250);
    if (bucket !== this.#filingBucket) {
      this.#filingBucket = bucket;
      this.#bucketCount = 0;
    }
    if (++this.#bucketCount > 20) Atomics.store(this.#state, 0, BigInt(now));
    Atomics.add(this.#state, 1, 1n);
  }

  /** Stops the worker. Waits up to five seconds for its connection to close, so the caller can keep the lease. */
  close() {
    this.#worker.ref();
    this.#worker.postMessage('close');
    if (Atomics.wait(this.#state, 2, 0n, 5000) === 'timed-out')
      console.error('Receipt ledger checkpoint did not finish within five seconds.');
  }
}
