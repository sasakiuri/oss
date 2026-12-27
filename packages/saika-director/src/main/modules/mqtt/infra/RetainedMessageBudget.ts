// SPDX-License-Identifier: Apache-2.0

/** Count UTF-8 topic bytes as well as payloads. Many tiny topics also cost broker memory. */
export const retainedLimits = {
  topicBytes: 65_535,
  payloadBytes: 4 * 1024 * 1024,
  topics: 65_536,
  totalBytes: 64 * 1024 * 1024,
} as const;

export function checkRetainedSize(topicBytes: number, payloadBytes: number): void {
  if (topicBytes < 1 || topicBytes > retainedLimits.topicBytes || payloadBytes > retainedLimits.payloadBytes) {
    throw new Error('Retained MQTT message exceeds the supported size.');
  }
}

export function checkRetainedTotals(topics: number, bytes: number): void {
  if (topics > retainedLimits.topics || bytes > retainedLimits.totalBytes) {
    throw new Error('Retained MQTT cache is full. Clear obsolete retained topics before adding more.');
  }
}

/** One per broker start. Account for replacements in constant time, including after a replay. */
export class RetainedMessageBudget {
  private readonly sizes = new Map<string, number>();
  private bytes = 0;

  apply(topic: string, payloadBytes: number, persist?: () => void): void {
    const topicBytes = Buffer.byteLength(topic);
    checkRetainedSize(topicBytes, payloadBytes);
    const previous = this.sizes.get(topic) ?? 0;
    const next = payloadBytes === 0 ? 0 : topicBytes + payloadBytes;
    const total = this.bytes - previous + next;
    const count = this.sizes.size - Number(previous > 0) + Number(next > 0);
    checkRetainedTotals(count, total);

    // A failed SQLite write must not consume capacity or release the old reservation.
    persist?.();
    if (next === 0) this.sizes.delete(topic);
    else this.sizes.set(topic, next);
    this.bytes = total;
  }
}
