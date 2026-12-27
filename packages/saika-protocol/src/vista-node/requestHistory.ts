// SPDX-License-Identifier: Apache-2.0
/** Remember each authenticated request until its entire replay window has elapsed. */
export class RequestHistory {
  private readonly expiries = new Map<string, number>();
  private latestExpiry = -Infinity;
  private scanThrough = -Infinity;

  constructor(
    private readonly capacity: number,
    private readonly retentionMs: number,
  ) {}

  consume(id: string, now: number): boolean {
    for (const [key, expiry] of this.expiries) {
      if (expiry < now) this.expiries.delete(key);
      else if (now > this.scanThrough) break;
    }
    if (this.expiries.has(id) || this.expiries.size >= this.capacity) return false;

    // Expiry follows insertion order unless the clock moves backwards.
    // After a correction, scan all entries until every earlier insertion has expired.
    const expiry = now + this.retentionMs;
    if (expiry < this.latestExpiry) this.scanThrough = this.latestExpiry;
    else this.latestExpiry = expiry;
    this.expiries.set(id, expiry);
    return true;
  }
}
