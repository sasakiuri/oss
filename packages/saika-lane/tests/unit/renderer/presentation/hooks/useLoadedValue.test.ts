// SPDX-License-Identifier: Apache-2.0
import { act, renderHook } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import { useLoadedValue } from '@/renderer/presentation/hooks/useLoadedValue';

/** A load whose replies the test sends, one pending request per call. */
function controlledLoad<T>() {
  const pending: Array<{ resolve: (value: T) => void; reject: (error: unknown) => void }> = [];
  const load = vi.fn(
    () =>
      new Promise<T>((resolve, reject) => {
        pending.push({ resolve, reject });
      }),
  );
  return { load, pending };
}

describe('useLoadedValue', () => {
  it('loads on mount and stores the reply', async () => {
    const { load, pending } = controlledLoad<string>();
    const { result } = renderHook(() => useLoadedValue(load, []));

    expect(result.current).toMatchObject({ value: null, error: null, loading: true });
    expect(load).toHaveBeenCalledOnce();

    await act(async () => pending[0]!.resolve('first'));

    expect(result.current).toMatchObject({ value: 'first', error: null, loading: false });
  });

  it('stores the rejection of a failed load as it is', async () => {
    const { load, pending } = controlledLoad<string>();
    const { result } = renderHook(() => useLoadedValue(load, []));

    await act(async () => pending[0]!.reject('unreadable'));

    expect(result.current).toMatchObject({ value: null, error: 'unreadable', loading: false });
  });

  it('keeps the value while reloading, clears the error and stores only the newest reply', async () => {
    const { load, pending } = controlledLoad<string>();
    const { result } = renderHook(() => useLoadedValue(load, []));
    await act(async () => pending[0]!.resolve('first'));
    act(() => result.current.reload());
    await act(async () => pending[1]!.reject(new Error('Read failed')));
    expect(result.current).toMatchObject({ value: 'first', error: new Error('Read failed'), loading: false });

    act(() => result.current.reload());
    expect(result.current).toMatchObject({ value: 'first', error: null, loading: true });
    act(() => result.current.reload());
    await act(async () => pending[3]!.resolve('newest'));
    await act(async () => pending[2]!.resolve('replaced'));

    expect(load).toHaveBeenCalledTimes(4);
    expect(result.current).toMatchObject({ value: 'newest', error: null, loading: false });
  });

  it('loads again when the deps change and drops the reply of the earlier deps', async () => {
    const { load, pending } = controlledLoad<string>();
    const { result, rerender } = renderHook(({ id }) => useLoadedValue(() => load().then((v) => `${id}:${v}`), [id]), {
      initialProps: { id: 'a' },
    });

    rerender({ id: 'b' });
    await act(async () => pending[1]!.resolve('reply'));
    await act(async () => pending[0]!.reject(new Error('stale')));

    expect(load).toHaveBeenCalledTimes(2);
    expect(result.current).toMatchObject({ value: 'b:reply', error: null, loading: false });
  });

  it('drops a reply that arrives after unmount', async () => {
    const { load, pending } = controlledLoad<string>();
    const { result, unmount } = renderHook(() => useLoadedValue(load, []));
    const rendered = result.current;

    unmount();
    await act(async () => pending[0]!.resolve('late'));

    expect(result.current).toBe(rendered);
    expect(rendered).toMatchObject({ value: null, loading: true });
  });

  it('stores a set value and clears the error', async () => {
    const { load, pending } = controlledLoad<string>();
    const { result } = renderHook(() => useLoadedValue(load, []));
    await act(async () => pending[0]!.reject(new Error('Read failed')));

    act(() => result.current.set('answer'));

    expect(result.current).toMatchObject({ value: 'answer', error: null, loading: false });
  });
});
