import { act, renderHook, waitFor } from '@testing-library/react';
import { StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
  useScopedQuery,
  type ScopedQueryErrorClearing,
  type ScopedQueryPolling,
} from '@/renderer/presentation/hooks/useScopedQuery';

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const fetch = vi.fn<(scope: string) => Promise<string>>();
const setError = vi.fn<(message: string | null) => void>();
const onData = vi.fn<(data: string) => void>();

function renderQuery(scope = 'A', wrapper?: typeof StrictMode) {
  return renderHook(
    ({ scope: key }: { scope: string }) =>
      useScopedQuery(key, { fetch: () => fetch(key), setError, failure: 'Failed to load', onData }),
    { initialProps: { scope }, wrapper },
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  fetch.mockImplementation(async (scope) => `data of ${scope}`);
});

describe('useScopedQuery', () => {
  it('reads the scope when it mounts and clears the error first', async () => {
    const { result } = renderQuery();
    expect(result.current.loading).toBe(true);
    expect(result.current.data).toBeNull();
    await waitFor(() => expect(result.current.data).toBe('data of A'));
    expect(result.current.loading).toBe(false);
    expect(setError.mock.calls).toEqual([[null]]);
    expect(onData).toHaveBeenCalledExactlyOnceWith('data of A');
  });

  it('keeps the newest response when an older request finishes last', async () => {
    const older = deferred<string>();
    fetch.mockReturnValueOnce(older.promise).mockResolvedValueOnce('newer');
    const { result } = renderQuery();
    await act(() => result.current.reload());
    expect(result.current.data).toBe('newer');
    await act(async () => older.resolve('older'));
    expect(result.current.data).toBe('newer');
    expect(result.current.loading).toBe(false);
    expect(onData).toHaveBeenCalledExactlyOnceWith('newer');
  });

  it('clears the data when the scope changes and ignores the earlier visit, also on a return to its scope', async () => {
    const first = deferred<string>();
    fetch.mockReturnValueOnce(first.promise);
    const { result, rerender } = renderQuery('A');
    rerender({ scope: 'B' });
    await waitFor(() => expect(result.current.data).toBe('data of B'));
    const next = deferred<string>();
    fetch.mockReturnValueOnce(next.promise);
    rerender({ scope: 'A' });
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(async () => first.resolve('old visit of A'));
    expect(result.current.data).toBeNull();
    await act(async () => next.resolve('new visit of A'));
    expect(result.current.data).toBe('new visit of A');
  });

  it('reports a failed request with its message, or the fallback for a non-error value, and keeps the data', async () => {
    const { result } = renderQuery();
    await waitFor(() => expect(result.current.data).toBe('data of A'));
    fetch.mockRejectedValueOnce(new Error('Ledger unavailable'));
    await act(() => result.current.reload());
    fetch.mockRejectedValueOnce('bridge closed');
    await act(() => result.current.reload());
    expect(setError.mock.calls).toEqual([[null], [null], ['Ledger unavailable'], [null], ['Failed to load']]);
    expect(result.current.data).toBe('data of A');
    expect(result.current.loading).toBe(false);
  });

  it('ignores a failure of a request that a newer one replaced', async () => {
    const older = deferred<string>();
    fetch.mockReturnValueOnce(older.promise).mockResolvedValueOnce('newer');
    const { result } = renderQuery();
    await act(() => result.current.reload());
    await act(async () => older.reject(new Error('Old failure')));
    expect(setError).not.toHaveBeenCalledWith('Old failure');
  });

  it('makes pending requests stale when the visit is invalidated', async () => {
    const pending = deferred<string>();
    fetch.mockReturnValueOnce(pending.promise);
    const { result } = renderQuery();
    act(() => result.current.visit.invalidate());
    await act(async () => pending.resolve('stale'));
    expect(result.current.data).toBeNull();
  });

  it('sets the data only while the visit that rendered the setter lasts', async () => {
    const { result, rerender } = renderQuery('A');
    await waitFor(() => expect(result.current.data).toBe('data of A'));
    const { set } = result.current;
    act(() => set('changed by a command'));
    expect(result.current.data).toBe('changed by a command');
    rerender({ scope: 'B' });
    await waitFor(() => expect(result.current.data).toBe('data of B'));
    act(() => set('late command of A'));
    expect(result.current.data).toBe('data of B');
  });

  it('stores a command answer as the newest response and drops the requests in flight', async () => {
    const pending = deferred<string>();
    fetch.mockReturnValueOnce(pending.promise);
    const { result, rerender } = renderQuery('A');
    expect(result.current.loading).toBe(true);
    const { setNewest } = result.current;
    act(() => setNewest('answered by a command'));
    expect(result.current.data).toBe('answered by a command');
    expect(result.current.loading).toBe(false);
    await act(async () => pending.resolve('older read'));
    expect(result.current.data).toBe('answered by a command');
    rerender({ scope: 'B' });
    await waitFor(() => expect(result.current.data).toBe('data of B'));
    act(() => setNewest('late command of A'));
    expect(result.current.data).toBe('data of B');
  });

  it('does not request after the owner unmounted', async () => {
    const { result, unmount } = renderQuery();
    await waitFor(() => expect(result.current.loading).toBe(false));
    const { reload, visit } = result.current;
    unmount();
    await reload();
    expect(visit.active).toBe(false);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('requests again within the visit when the refresh signal changes and keeps the data meanwhile', async () => {
    const { result, rerender } = renderHook(
      ({ signal }: { signal: number }) =>
        useScopedQuery('A', { fetch: () => fetch('A'), setError, refreshSignal: signal }),
      { initialProps: { signal: 0 } },
    );
    await waitFor(() => expect(result.current.data).toBe('data of A'));
    const { visit } = result.current;
    const next = deferred<string>();
    fetch.mockReturnValueOnce(next.promise);
    rerender({ signal: 0 });
    expect(fetch).toHaveBeenCalledTimes(1);
    rerender({ signal: 1 });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(result.current.data).toBe('data of A');
    expect(result.current.visit).toBe(visit);
    await act(async () => next.resolve('refreshed'));
    expect(result.current.data).toBe('refreshed');
  });

  it('requests once when the scope and the refresh signal change together', async () => {
    const { result, rerender } = renderHook(
      ({ scope, signal }: { scope: string; signal: number }) =>
        useScopedQuery(scope, { fetch: () => fetch(scope), setError, refreshSignal: signal }),
      { initialProps: { scope: 'A', signal: 0 } },
    );
    await waitFor(() => expect(result.current.data).toBe('data of A'));
    rerender({ scope: 'B', signal: 1 });
    await waitFor(() => expect(result.current.data).toBe('data of B'));
    expect(fetch.mock.calls).toEqual([['A'], ['B']]);
    rerender({ scope: 'B', signal: 2 });
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(3));
  });

  it('ignores requests from a discarded Strict Mode effect', async () => {
    const discarded = deferred<string>();
    fetch.mockReturnValueOnce(discarded.promise).mockResolvedValueOnce('kept');
    const { result } = renderQuery('A', StrictMode);
    await waitFor(() => expect(result.current.data).toBe('kept'));
    await act(async () => discarded.reject(new Error('Discarded request')));
    expect(setError).not.toHaveBeenCalledWith('Discarded request');
    expect(result.current.data).toBe('kept');
  });

  it('describes a failure with describeFailure when it is given', async () => {
    fetch.mockRejectedValueOnce(new Error('Ledger unavailable'));
    renderHook(() => useScopedQuery('A', { fetch: () => fetch('A'), setError, describeFailure: String }));
    await waitFor(() => expect(setError).toHaveBeenLastCalledWith('Error: Ledger unavailable'));
  });

  it('requests nothing while disabled, keeps the data and requests within the visit when enabled', async () => {
    const { result, rerender } = renderHook(
      ({ enabled }: { enabled: boolean }) => useScopedQuery('A', { fetch: () => fetch('A'), setError, enabled }),
      { initialProps: { enabled: false } },
    );
    await act(async () => {});
    expect(fetch).not.toHaveBeenCalled();
    expect(result.current.loading).toBe(false);
    rerender({ enabled: true });
    await waitFor(() => expect(result.current.data).toBe('data of A'));
    const { visit } = result.current;
    rerender({ enabled: false });
    await act(() => result.current.reload());
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(result.current.data).toBe('data of A');
    fetch.mockResolvedValueOnce('reopened');
    rerender({ enabled: true });
    expect(result.current.data).toBe('data of A');
    await waitFor(() => expect(result.current.data).toBe('reopened'));
    expect(result.current.visit).toBe(visit);
  });

  describe('clearsError', () => {
    function renderClearing(clearsError: ScopedQueryErrorClearing) {
      return renderHook(() => useScopedQuery('A', { fetch: () => fetch('A'), setError, clearsError }));
    }

    it.each([
      ['onRequest', [[null], ['Ledger unavailable'], [null]]],
      ['onSuccess', [['Ledger unavailable'], [null]]],
      ['never', [['Ledger unavailable']]],
    ] as const)('clears the error as %s says', async (clearsError, calls) => {
      fetch.mockRejectedValueOnce(new Error('Ledger unavailable'));
      const { result } = renderClearing(clearsError);
      await waitFor(() => expect(setError).toHaveBeenCalledWith('Ledger unavailable'));
      await act(() => result.current.reload());
      expect(setError.mock.calls).toEqual(calls);
    });

    it.each([
      ['onRequest', [[null]]],
      ['onSuccess', [[null]]],
      ['never', []],
    ] as const)('lets a background request clear the error only when it succeeds (%s)', async (clearsError, calls) => {
      const { result } = renderClearing(clearsError);
      await waitFor(() => expect(result.current.data).toBe('data of A'));
      setError.mockClear();
      const pending = deferred<string>();
      fetch.mockReturnValueOnce(pending.promise);
      const background = result.current.reloadInBackground();
      expect(result.current.loading).toBe(false);
      expect(setError).not.toHaveBeenCalled();
      await act(async () => {
        pending.resolve('refreshed');
        await background;
      });
      expect(result.current.data).toBe('refreshed');
      expect(setError.mock.calls).toEqual(calls);
    });
  });

  describe('poll', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    function renderPolling(poll: ScopedQueryPolling, scope = 'A') {
      return renderHook(
        ({ scope: key, poll: polling }: { scope: string; poll: ScopedQueryPolling }) =>
          useScopedQuery(key, { fetch: () => fetch(key), setError, poll: polling }),
        { initialProps: { scope, poll } },
      );
    }

    it('requests in the background the interval after each request settled, also after a failure', async () => {
      vi.useFakeTimers();
      fetch.mockResolvedValueOnce('first').mockRejectedValueOnce(new Error('Disconnected'));
      const { result } = renderPolling({ intervalMs: 2_000 });
      await act(async () => {});
      expect(result.current.data).toBe('first');
      await act(() => vi.advanceTimersByTimeAsync(1_999));
      expect(fetch).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(setError).toHaveBeenLastCalledWith('Disconnected');
      expect(result.current.data).toBe('first');
      expect(result.current.loading).toBe(false);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(fetch).toHaveBeenCalledTimes(3);
      expect(result.current.data).toBe('data of A');
      expect(setError).toHaveBeenLastCalledWith(null);
    });

    it('keeps one poll chain when a request starts between polls', async () => {
      vi.useFakeTimers();
      const { result } = renderPolling({ intervalMs: 2_000 });
      await act(async () => {});
      await act(() => vi.advanceTimersByTimeAsync(1_000));
      await act(() => result.current.reload());
      await act(() => vi.advanceTimersByTimeAsync(1_999));
      expect(fetch).toHaveBeenCalledTimes(2);
      await act(() => vi.advanceTimersByTimeAsync(1));
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('drops a poll in flight while paused and polls at once when the pause ends', async () => {
      vi.useFakeTimers();
      const { result, rerender } = renderPolling({ intervalMs: 2_000 });
      await act(async () => {});
      const inFlight = deferred<string>();
      fetch.mockReturnValueOnce(inFlight.promise);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(fetch).toHaveBeenCalledTimes(2);

      rerender({ scope: 'A', poll: { intervalMs: 2_000, paused: true } });
      await act(async () => inFlight.resolve('older than the command'));
      expect(result.current.data).toBe('data of A');
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(fetch).toHaveBeenCalledTimes(2);

      fetch.mockResolvedValueOnce('after the command');
      rerender({ scope: 'A', poll: { intervalMs: 2_000, paused: false } });
      expect(fetch).toHaveBeenCalledTimes(3);
      await act(async () => {});
      expect(result.current.data).toBe('after the command');
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(fetch).toHaveBeenCalledTimes(4);
    });

    it('starts no request while paused, also on a refresh signal, and requests when the pause ends', async () => {
      const { result, rerender } = renderHook(
        ({ paused, signal }: { paused: boolean; signal: number }) =>
          useScopedQuery('A', {
            fetch: () => fetch('A'),
            setError,
            refreshSignal: signal,
            poll: { intervalMs: 2_000, paused },
          }),
        { initialProps: { paused: false, signal: 0 } },
      );
      await waitFor(() => expect(result.current.data).toBe('data of A'));
      rerender({ paused: true, signal: 0 });
      rerender({ paused: true, signal: 1 });
      await act(() => result.current.reload());
      expect(fetch).toHaveBeenCalledTimes(1);
      fetch.mockResolvedValueOnce('after the pause');
      rerender({ paused: false, signal: 1 });
      await waitFor(() => expect(result.current.data).toBe('after the pause'));
      expect(fetch).toHaveBeenCalledTimes(2);
    });

    it('stops polling when the visit ends', async () => {
      vi.useFakeTimers();
      const { rerender, unmount } = renderPolling({ intervalMs: 2_000 });
      await act(async () => {});
      rerender({ scope: 'B', poll: { intervalMs: 2_000 } });
      await act(async () => {});
      expect(fetch.mock.calls).toEqual([['A'], ['B']]);
      await act(() => vi.advanceTimersByTimeAsync(2_000));
      expect(fetch.mock.calls).toEqual([['A'], ['B'], ['B']]);
      unmount();
      await act(() => vi.advanceTimersByTimeAsync(10_000));
      expect(fetch).toHaveBeenCalledTimes(3);
    });

    it('clears loading when mounted, switched, or interrupted while paused', async () => {
      const { result, rerender } = renderPolling({ intervalMs: 2_000, paused: true }, 'A');
      await act(async () => {});
      expect(fetch).not.toHaveBeenCalled();
      expect(result.current.loading).toBe(false);

      const pending = deferred<string>();
      fetch.mockReturnValueOnce(pending.promise);
      rerender({ scope: 'A', poll: { intervalMs: 2_000, paused: false } });
      await act(async () => pending.resolve('loaded-A'));
      expect(result.current.data).toBe('loaded-A');

      const inFlightReload = deferred<string>();
      fetch.mockReturnValueOnce(inFlightReload.promise);
      act(() => {
        void result.current.reload();
      });
      expect(result.current.loading).toBe(true);
      rerender({ scope: 'A', poll: { intervalMs: 2_000, paused: true } });
      expect(result.current.loading).toBe(false);

      rerender({ scope: 'B', poll: { intervalMs: 2_000, paused: true } });
      await act(async () => {});
      expect(result.current.data).toBeNull();
      expect(result.current.loading).toBe(false);
    });
  });
});
