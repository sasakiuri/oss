// SPDX-License-Identifier: Apache-2.0
import type { SnapshotEntry } from '../shared/model';

import type { StoreWriteResult } from './AtomicStore';

export interface SnapshotWrite {
  readonly entry: SnapshotEntry;
  readonly isCurrent: () => boolean;
  resolve(result: StoreWriteResult): void;
  reject(error: unknown): void;
}

/** Allow one short arrival window, then drain subsequent arrivals in order without overlapping saves. */
export class SnapshotWriteQueue {
  private readonly pending: SnapshotWrite[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private draining: Promise<void> | null = null;

  constructor(private readonly persist: (batch: readonly SnapshotWrite[]) => Promise<void>) {}

  enqueue(entry: SnapshotEntry, isCurrent: () => boolean): Promise<StoreWriteResult> {
    return new Promise((resolve, reject) => {
      this.pending.push({ entry, isCurrent, resolve, reject });
      this.schedule();
    });
  }

  /** Shutdown also waits for arrivals queued while a previous save was finishing. */
  async flush(): Promise<void> {
    do {
      if (this.timer) {
        clearTimeout(this.timer);
        this.timer = null;
      }
      await this.drain();
    } while (this.pending.length);
  }

  private schedule(): void {
    if (this.timer || this.draining || !this.pending.length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.drain();
    }, 20);
  }

  private drain(): Promise<void> {
    if (this.draining) return this.draining;
    this.draining = this.writeBatches().finally(() => {
      this.draining = null;
      this.schedule();
    });
    return this.draining;
  }

  private async writeBatches(): Promise<void> {
    while (this.pending.length) {
      const batch = this.pending.splice(0);
      try {
        await this.persist(batch);
      } catch (error) {
        // Already settled entries keep their individual validation or ownership outcome.
        for (const update of batch) update.reject(error);
      }
    }
  }
}
