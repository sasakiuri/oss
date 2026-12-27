// SPDX-License-Identifier: Apache-2.0
/** Deduplicates commands by commandId for five minutes. */

export class CommandIdempotencyGuard {
  private readonly processed = new Map<string, number>();
  private readonly ttlMs: number;

  constructor(ttlMs: number = 5 * 60 * 1000) {
    this.ttlMs = ttlMs;
  }

  /**
   * Checks whether the command has already been processed, and marks it if not
   * @returns true if already processed (should skip), false if new
   */
  check(commandId: string): boolean {
    // A venue clock correction must not expire a command early or extend its lifetime.
    const now = performance.now();
    this.cleanup(now);
    if (this.processed.has(commandId)) {
      return true;
    }
    this.processed.set(commandId, now);
    return false;
  }

  forget(commandId: string): void {
    this.processed.delete(commandId);
  }

  private cleanup(now: number): void {
    // Monotonic insertion times put all expired entries before the first live one.
    for (const [id, acceptedAt] of this.processed) {
      if (now - acceptedAt <= this.ttlMs) break;
      this.processed.delete(id);
    }
  }

  get size(): number {
    return this.processed.size;
  }

  clear(): void {
    this.processed.clear();
  }
}
