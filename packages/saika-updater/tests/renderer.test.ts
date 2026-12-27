// @vitest-environment jsdom
// SPDX-License-Identifier: Apache-2.0
import { act, renderHook, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useAppUpdate, type AppUpdateSource } from '../src/renderer';
import type { AppUpdateStateDto } from '../src/state';

const state = (overrides: Partial<AppUpdateStateDto> = {}): AppUpdateStateDto => ({
  status: 'idle',
  currentVersion: '1.0.0',
  targetVersion: null,
  releaseName: null,
  releaseDate: null,
  releaseNotes: null,
  downloadPercent: null,
  transferredBytes: null,
  totalBytes: null,
  bytesPerSecond: null,
  lastCheckedAt: null,
  errorMessage: null,
  canCheckForUpdates: true,
  canInstallUpdate: false,
  ...overrides,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/** A source whose sent states are delivered with `send`; `calls` records the order of subscription and reads. */
function source(overrides: Partial<AppUpdateSource> = {}) {
  const calls: string[] = [];
  let listener: ((next: AppUpdateStateDto) => void) | null = null;
  const unsubscribe = vi.fn(() => {
    listener = null;
  });
  const updates: AppUpdateSource = {
    onChange: (next) => {
      calls.push('onChange');
      listener = next;
      return unsubscribe;
    },
    getState: vi.fn(async () => {
      calls.push('getState');
      return state();
    }),
    check: vi.fn(async () => state({ status: 'no-update' })),
    install: vi.fn(async () => undefined),
    ...overrides,
  };
  const send = (next: AppUpdateStateDto) => act(() => listener?.(next));
  return { updates, calls, unsubscribe, send };
}

describe('useAppUpdate', () => {
  it('subscribes before reading the current state and unsubscribes on unmount', async () => {
    const { updates, calls, unsubscribe } = source();
    const { result, unmount } = renderHook(() => useAppUpdate(updates));

    expect(result.current.state).toBeNull();
    await waitFor(() => expect(result.current.state).toEqual(state()));
    expect(calls).toEqual(['onChange', 'getState']);
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(false);

    unmount();
    expect(unsubscribe).toHaveBeenCalledOnce();
  });

  it('keeps a state sent while the first read is pending', async () => {
    const read = deferred<AppUpdateStateDto>();
    const { updates, send } = source({ getState: () => read.promise });
    const { result } = renderHook(() => useAppUpdate(updates));

    send(state({ status: 'downloaded', canInstallUpdate: true }));
    await act(async () => read.resolve(state()));

    expect(result.current.state?.status).toBe('downloaded');
  });

  it('clears the old install permission while the new source is loading', async () => {
    const first = source({ getState: async () => state({ status: 'downloaded', canInstallUpdate: true }) });
    const read = deferred<AppUpdateStateDto>();
    const next = source({ getState: () => read.promise });
    const { result, rerender } = renderHook((updates: AppUpdateSource) => useAppUpdate(updates), {
      initialProps: first.updates,
    });
    await waitFor(() => expect(result.current.state?.canInstallUpdate).toBe(true));

    rerender(next.updates);
    expect(result.current.state).toBeNull();
    await act(async () => read.reject(new Error('Unavailable')));
    expect(result.current.error).toBe('Unavailable');
    expect(result.current.state).toBeNull();
  });

  it.each(['resolve', 'reject'] as const)('keeps a completed check over a late initial read (%s)', async (outcome) => {
    const read = deferred<AppUpdateStateDto>();
    const { updates } = source({ getState: () => read.promise });
    const { result } = renderHook(() => useAppUpdate(updates));
    await act(() => result.current.check());
    await act(async () => {
      if (outcome === 'resolve') read.resolve(state());
      else read.reject(new Error('old read'));
    });
    expect(result.current.state?.status).toBe('no-update');
    expect(result.current.error).toBeNull();
  });

  it.each(['resolve', 'reject'] as const)('waits for all checks but keeps the newest answer (%s)', async (outcome) => {
    const earlier = deferred<AppUpdateStateDto>();
    const check = vi
      .fn<AppUpdateSource['check']>()
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValue(
        state({
          status: 'downloaded',
          canInstallUpdate: true,
        }),
      );
    const { updates } = source({ check });
    const { result } = renderHook(() => useAppUpdate(updates));
    await waitFor(() => expect(result.current.state).not.toBeNull());

    let first!: Promise<void>;
    await act(async () => {
      first = result.current.check();
      await result.current.check();
    });
    expect.soft(result.current.busy).toBe(true);
    await act(async () => {
      if (outcome === 'resolve') earlier.resolve(state());
      else earlier.reject(new Error('old check'));
      await first;
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.state?.canInstallUpdate).toBe(true);
    expect(result.current.error).toBeNull();
  });

  it.each(['resolve', 'reject'] as const)('drops a late read from the previous subscription (%s)', async (outcome) => {
    const read = deferred<AppUpdateStateDto>();
    const first = source({ getState: () => read.promise });
    const current = state({ status: 'downloaded', canInstallUpdate: true });
    const next = source({ getState: async () => current });
    const { result, rerender } = renderHook((updates: AppUpdateSource) => useAppUpdate(updates), {
      initialProps: first.updates,
    });
    rerender(next.updates);
    expect(first.unsubscribe).toHaveBeenCalledOnce();
    await waitFor(() => expect(result.current.state).toEqual(current));
    await act(async () => {
      if (outcome === 'resolve') read.resolve(state());
      else read.reject(new Error('previous source'));
    });
    expect(result.current.state).toEqual(current);
    expect(result.current.error).toBeNull();
  });

  it.each(['check', 'install'] as const)('isolates an old %s from the next subscription', async (action) => {
    const previous = deferred<AppUpdateStateDto>();
    const current = deferred<AppUpdateStateDto>();
    const first = source({
      check: () => previous.promise,
      install: async () => {
        await previous.promise;
      },
    });
    const next = source({ check: () => current.promise });
    const { result, rerender } = renderHook((updates: AppUpdateSource) => useAppUpdate(updates), {
      initialProps: first.updates,
    });
    await waitFor(() => expect(result.current.state).toEqual(state()));
    let oldAction!: Promise<void>;
    act(() => {
      oldAction = result.current[action]();
    });
    expect(result.current.busy).toBe(true);

    rerender(next.updates);
    expect.soft(result.current.busy).toBe(false);
    let newAction!: Promise<void>;
    act(() => {
      newAction = result.current.check();
    });
    await act(async () => {
      previous.reject(new Error('previous source'));
      await oldAction;
    });
    expect.soft(result.current.error).toBeNull();
    expect.soft(result.current.busy).toBe(true);
    await act(async () => {
      current.resolve(state({ status: 'no-update' }));
      await newAction;
    });
    expect(result.current.busy).toBe(false);
    expect(result.current.state?.status).toBe('no-update');
  });

  it('drops a read failure older than a state notification', async () => {
    const read = deferred<AppUpdateStateDto>();
    const { updates, send } = source({ getState: () => read.promise });
    const { result } = renderHook(() => useAppUpdate(updates));
    send(state({ status: 'checking' }));
    await act(async () => read.reject(new Error('late read')));
    expect(result.current.error).toBeNull();
    expect(result.current.state?.status).toBe('checking');
  });

  it('shows a failed read until a sent state replaces it', async () => {
    const { updates, send } = source({ getState: () => Promise.reject(new Error('Main process unavailable')) });
    const { result } = renderHook(() => useAppUpdate(updates));

    await waitFor(() => expect(result.current.error).toBe('Main process unavailable'));
    send(state({ status: 'checking' }));

    expect(result.current.error).toBeNull();
    expect(result.current.state?.status).toBe('checking');
  });

  it('shows the error of an error state unless a failure of its own is newer', async () => {
    const { updates, send } = source({
      getState: async () => state({ status: 'error', errorMessage: 'Download failed' }),
      check: () => Promise.reject('Offline'),
    });
    const { result } = renderHook(() => useAppUpdate(updates));

    await waitFor(() => expect(result.current.error).toBe('Download failed'));
    await act(() => result.current.check());
    expect(result.current.error).toBe('Offline');

    act(() => result.current.clearError());
    expect(result.current.error).toBe('Download failed');
    send(state({ status: 'error', errorMessage: null }));
    expect(result.current.error).toBeNull();
  });

  it('applies a check result and reports the check as busy until it ends', async () => {
    const checked = deferred<AppUpdateStateDto>();
    const { updates } = source({ check: () => checked.promise });
    const { result } = renderHook(() => useAppUpdate(updates));
    await waitFor(() => expect(result.current.state).not.toBeNull());

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.check();
    });
    expect(result.current.busy).toBe(true);
    await act(async () => {
      checked.resolve(state({ status: 'available', targetVersion: '1.1.0' }));
      await pending;
    });

    expect(result.current.busy).toBe(false);
    expect(result.current.state).toMatchObject({ status: 'available', targetVersion: '1.1.0' });
  });

  it('drops a check result older than a state sent during the check', async () => {
    const checked = deferred<AppUpdateStateDto>();
    const { updates, send } = source({ check: () => checked.promise });
    const { result } = renderHook(() => useAppUpdate(updates));
    await waitFor(() => expect(result.current.state).not.toBeNull());

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.check();
    });
    send(state({ status: 'downloaded', canInstallUpdate: true }));
    await act(async () => {
      checked.resolve(state({ status: 'checking' }));
      await pending;
    });

    expect(result.current.state?.status).toBe('downloaded');
  });

  it('ignores a check failure after a newer notification', async () => {
    const checked = deferred<AppUpdateStateDto>();
    const { updates, send } = source({ check: () => checked.promise });
    const { result } = renderHook(() => useAppUpdate(updates));
    let pending!: Promise<void>;
    act(() => {
      pending = result.current.check();
    });
    send(state({ status: 'downloaded', canInstallUpdate: true }));
    await act(async () => {
      checked.reject(new Error('old check'));
      await pending;
    });
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(false);
  });

  it('installs, clears the previous failure and shows a failed installation', async () => {
    const install = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('Update installation was cancelled.'))
      .mockResolvedValueOnce(undefined);
    const { updates } = source({ install });
    const { result } = renderHook(() => useAppUpdate(updates));
    await waitFor(() => expect(result.current.state).not.toBeNull());

    await act(() => result.current.install());
    expect(result.current.error).toBe('Update installation was cancelled.');
    expect(result.current.busy).toBe(false);

    await act(() => result.current.install());
    expect(result.current.error).toBeNull();
    expect(install).toHaveBeenCalledTimes(2);
  });

  it('delivers nothing after unmount', async () => {
    const read = deferred<AppUpdateStateDto>();
    const checked = deferred<AppUpdateStateDto>();
    const { updates } = source({ getState: () => read.promise, check: () => checked.promise });
    const { result, unmount } = renderHook(() => useAppUpdate(updates));

    let pending!: Promise<void>;
    act(() => {
      pending = result.current.check();
    });
    unmount();
    await act(async () => {
      read.reject(new Error('late read'));
      checked.reject(new Error('late check'));
      await pending;
    });

    expect(result.current.state).toBeNull();
    expect(result.current.error).toBeNull();
    expect(result.current.busy).toBe(true);
  });

  it('ignores a sent state and a read that arrive after unmount', async () => {
    const read = deferred<AppUpdateStateDto>();
    let listener!: (next: AppUpdateStateDto) => void;
    const updates: AppUpdateSource = {
      onChange: (next) => {
        listener = next;
        return () => undefined;
      },
      getState: () => read.promise,
      check: async () => state(),
      install: async () => undefined,
    };
    const { result, unmount } = renderHook(() => useAppUpdate(updates));

    unmount();
    await act(async () => {
      listener(state({ status: 'checking' }));
      read.resolve(state({ status: 'no-update' }));
    });

    expect(result.current.state).toBeNull();
  });
});
