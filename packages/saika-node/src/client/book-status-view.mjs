// SPDX-License-Identifier: Apache-2.0
// @ts-check
import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { isDeepStrictEqual } from 'node:util';

import { validateRecord } from '../wire.mjs';

export class BookStatusView {
  constructor(bookId, monotonic = () => performance.now(), attempt = null) {
    this.publicationId = validateRecord('Id', bookId);
    this.attempt = attempt;
    this.id = attempt ? validateRecord('Id', attempt.attemptId) : this.publicationId;
    this.now = monotonic;
    this.record = null;
    this.freshness = 'DISCONNECTED';
    this.newGeneration();
  }

  newGeneration() {
    this.generation = randomUUID();
    this.cursor = 0n;
    this.history = [];
  }

  snapshot() {
    if (!this.record) return null;
    return {
      schemaVersion: '3.0',
      viewId: this.id,
      generation: this.generation,
      cursor: String(this.cursor),
      resultRevision: this.record.edition,
      publicationRevision: this.record.statusRevision,
      currentPublicationStatus: this.record.currentStatus,
      freshness: this.freshness,
      completeness: 'RECONCILED',
      data: {
        publicationId: this.publicationId,
        headPublicationId: this.record.headPublicationId,
        ...(this.attempt && {
          attempt: {
            ...this.attempt,
            totalScore: this.record.currentStatus === 'CURRENT' ? this.attempt.totalScore : null,
          },
        }),
      },
    };
  }

  update(value) {
    if (
      value &&
      this.record &&
      (value.edition !== this.record.edition ||
        BigInt(value.statusRevision) < BigInt(this.record.statusRevision) ||
        (value.statusRevision === this.record.statusRevision && !isDeepStrictEqual(value, this.record)))
    )
      value = null;
    const freshness = value ? 'LIVE' : 'STALE';
    if ((!value && !this.record) || (freshness === this.freshness && (!value || isDeepStrictEqual(value, this.record))))
      return null;
    const previous = this.record;
    this.record = value ?? previous;
    this.freshness = freshness;
    if (!previous) return null;
    const fromCursor = String(this.cursor++);
    const snapshot = this.snapshot();
    const delta = {
      schemaVersion: '3.0',
      viewId: this.id,
      generation: this.generation,
      fromCursor,
      toCursor: snapshot.cursor,
      resultRevision: snapshot.resultRevision,
      changes: [
        {
          operation: 'UPSERT',
          entityType: this.attempt ? 'CERTIFIED_ATTEMPT_RESULT' : 'RESULTS_BOOK_STATUS',
          entityId: this.id,
          data: {
            publicationRevision: snapshot.publicationRevision,
            currentPublicationStatus: snapshot.currentPublicationStatus,
            freshness,
            ...snapshot.data,
          },
        },
      ],
    };
    this.history.push({ time: this.now(), delta });
    this.trim();
    return delta;
  }

  trim() {
    const expires = this.now() - 600_000;
    while (this.history.length && (this.history.length > 50_000 || this.history[0].time < expires))
      this.history.shift();
  }

  reset(reason) {
    return { type: 'RESET_REQUIRED', viewId: this.id, reason };
  }

  resume(generation, after) {
    if (generation !== this.generation) return this.reset('GENERATION_CHANGED');
    this.trim();
    if (
      after === null ||
      BigInt(after) > this.cursor ||
      BigInt(after) < BigInt(this.history[0]?.delta.fromCursor ?? this.cursor)
    )
      return this.reset('CURSOR_EXPIRED');
    const count = Number(this.cursor - BigInt(after));
    if (count > 256) return this.reset('CLIENT_TOO_SLOW');
    return count ? this.history.slice(-count).map(({ delta }) => delta) : [];
  }

  heartbeat() {
    this.trim();
    return {
      type: 'HEARTBEAT',
      viewId: this.id,
      generation: this.generation,
      highWatermark: String(this.cursor),
      serverRecordedAt: new Date().toISOString(),
    };
  }
}
