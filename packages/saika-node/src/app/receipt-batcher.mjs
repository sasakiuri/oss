// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { ApiError } from '../wire.mjs';

/**
 * Files queued case receipts together, in one write transaction per group: at most 64 requests or 512 KiB of
 * source bytes. A lone clerk's receipt commits on the next event-loop turn; concurrent desks share a brief commit
 * window. Each request files itself in its own savepoint; an ApiError rejects only that request.
 */
export class ReceiptBatcher {
  /** @type {{ file: () => any, resolve: (value: any) => void, reject: (error: any) => void, result?: any, error?: any }[]} */
  #requests = [];
  #bytes = 0;
  /** @type {NodeJS.Timeout | undefined} */
  #timer;
  #delayMs = 0;

  /** @param {import('node:sqlite').DatabaseSync} db */
  constructor(db) {
    this.db = db;
  }

  /**
   * @param {number} byteLength The request's source bytes.
   * @param {() => any} file Files the receipt inside the group's transaction and returns its result.
   * @returns {Promise<any>}
   */
  queue(byteLength, file) {
    if (this.#bytes + byteLength > 512 * 1024) this.flush();
    const pending = Promise.withResolvers();
    this.#bytes += byteLength;
    this.#requests.push({ ...pending, file });
    if (this.#requests.length === 64) this.flush();
    else this.#timer ??= setTimeout(() => this.flush(), this.#delayMs);
    return pending.promise;
  }

  /**
   * Files the queued receipts now.
   * @param {boolean} [commitOpenTransaction] A verified incoming venue delivery already holds the write transaction
   *   on this ledger; file the receipts in it and commit it, or throw.
   */
  flush(commitOpenTransaction = false) {
    if (!this.#requests.length) {
      if (commitOpenTransaction) this.db.exec('COMMIT');
      return;
    }
    clearTimeout(this.#timer);
    this.#timer = undefined;
    const requests = this.#requests;
    this.#requests = [];
    this.#bytes = 0;
    // A lone clerk can file again on the next event-loop turn. Concurrent desks share a brief commit window.
    this.#delayMs = requests.length === 1 ? 0 : 8;
    try {
      if (!commitOpenTransaction) this.db.exec('BEGIN IMMEDIATE');
      for (const request of requests) {
        try {
          request.result = request.file();
        } catch (error) {
          if (!(error instanceof ApiError) || !this.db.isTransaction) throw error;
          request.error = error;
        }
      }
      this.db.exec('COMMIT');
    } catch (error) {
      try {
        if (this.db.isTransaction) this.db.exec('ROLLBACK');
      } catch (rollbackError) {
        error = rollbackError;
      }
      for (const request of requests) request.reject(error);
      if (commitOpenTransaction) throw error;
      return;
    }
    for (const request of requests) {
      if (request.error) request.reject(request.error);
      else request.resolve(request.result);
    }
  }
}
