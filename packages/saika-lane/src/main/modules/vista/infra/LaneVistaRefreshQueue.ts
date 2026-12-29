// SPDX-License-Identifier: Apache-2.0
import { setImmediate } from 'node:timers/promises';

import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';

import { errorMessage } from '@/shared/errors/errorMessage';

/** A pending full refresh covers every competition ID queued before capture begins. */
export class LaneVistaRefreshQueue {
  private readonly refreshes = new SerialQueue();
  private pendingRefresh: { ids: Set<string> | null; promise: Promise<void> } | null = null;
  private refreshError: string | null = null;
  private disposed = false;

  constructor(private readonly capture: (ids: ReadonlySet<string> | null) => Promise<void>) {}

  get error(): string | null {
    return this.refreshError;
  }

  dispose(): void {
    this.disposed = true;
    this.pendingRefresh = null;
  }

  refresh(competitionId?: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.pendingRefresh) {
      if (competitionId === undefined) this.pendingRefresh.ids = null;
      else this.pendingRefresh.ids?.add(competitionId);
      return this.pendingRefresh.promise;
    }
    const request = {
      ids: competitionId === undefined ? null : new Set([competitionId]),
      promise: this.refreshes.run(async () => {
        // Let serial data and IPC run before projection work. Events arriving
        // during a capture schedule a subsequent pass; pending events share one.
        await setImmediate();
        this.pendingRefresh = null;
        if (this.disposed) return;
        await this.capture(request.ids);
        this.refreshError = null;
      }),
    };
    this.pendingRefresh = request;
    // Recorded before the next queued pass starts, as that pass clears it on success.
    void request.promise.catch((error: unknown) => {
      this.refreshError = errorMessage(error, 'Vista snapshot persistence failed');
    });
    return request.promise;
  }
}
