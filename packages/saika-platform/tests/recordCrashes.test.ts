// SPDX-License-Identifier: Apache-2.0
import { describe, expect, it, vi } from 'vitest';

import { recordCrashes } from '../src/recordCrashes';

/** Node emits this event before handling an uncaught exception; its typings omit it from `process.emit`. */
const crash = (error: unknown, origin: string) =>
  (process as NodeJS.EventEmitter).emit('uncaughtExceptionMonitor', error, origin);

describe('recordCrashes', () => {
  it('records each uncaught exception with its origin until it is removed', () => {
    const record = vi.fn();
    const before = process.listenerCount('uncaughtExceptionMonitor');
    const remove = recordCrashes(record);
    const error = new Error('lost connection');
    crash(error, 'unhandledRejection');
    expect(record).toHaveBeenCalledExactlyOnceWith('unhandledRejection', error);

    remove();
    expect(process.listenerCount('uncaughtExceptionMonitor')).toBe(before);
    crash(error, 'uncaughtException');
    expect(record).toHaveBeenCalledOnce();
  });

  it('ignores a failure of the recorder', () => {
    const remove = recordCrashes(() => {
      throw new Error('log file unavailable');
    });
    expect(() => crash(new Error('crash'), 'uncaughtException')).not.toThrow();
    remove();
  });
});
