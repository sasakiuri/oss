// SPDX-License-Identifier: Apache-2.0
/** Deduplicates commands by commandId for five minutes. */

export class CommandIdempotencyGuard {
  private readonly processed: Map<string, Date> = new Map();
  private readonly ttlMs: number;

  constructor(ttlMs: number = 5 * 60 * 1000) {
    this.ttlMs = ttlMs;
  }

  /**
   * Checks whether the command has already been processed, and marks it if not
   * @returns true if already processed (should skip), false if new
   */
  check(commandId: string): boolean {
    this.cleanup();
    if (this.processed.has(commandId)) {
      return true;
    }
    this.processed.set(commandId, new Date());
    return false;
  }

  forget(commandId: string): void {
    this.processed.delete(commandId);
  }

  private cleanup(): void {
    const now = Date.now();
    for (const [id, date] of this.processed) {
      if (now - date.getTime() > this.ttlMs) {
        this.processed.delete(id);
      }
    }
  }

  get size(): number {
    return this.processed.size;
  }

  clear(): void {
    this.processed.clear();
  }
}
