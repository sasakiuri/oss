import type { PropsWithChildren } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { EventBusProvider } from '@/renderer/events/EventBusProvider';
import { TestEventBus } from '../../../../../helpers/renderer/TestEventBus';
import { useBoardLaneData } from '@/renderer/presentation/features/boards/useBoardLaneData';

import { deferred } from './fixtures';

vi.mock('@/shared/logging', () => ({
  Logger: {
    create: () => ({ error: vi.fn() }),
  },
}));

function renderBoard(loadFn: () => Promise<Array<{ id: string }>>) {
  const bus = new TestEventBus();
  const wrapper = ({ children }: PropsWithChildren) => <EventBusProvider bus={bus}>{children}</EventBusProvider>;
  return { bus, ...renderHook(() => useBoardLaneData({ loadFn }), { wrapper }) };
}

describe('useBoardLaneData', () => {
  afterEach(() => vi.useRealTimers());

  it('debounces changes from the last notification and cancels the pending read on close', async () => {
    const loadFn = vi.fn(async () => []);
    const { bus, result, unmount } = renderBoard(loadFn);
    await waitFor(() => expect(result.current.loading).toBe(false));
    vi.useFakeTimers();
    const notify = () => bus.emit('boardLanesChanged', { fields: null });

    notify();
    vi.advanceTimersByTime(200);
    notify();
    vi.advanceTimersByTime(299);
    expect(loadFn).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(loadFn).toHaveBeenCalledTimes(2);

    notify();
    unmount();
    vi.advanceTimersByTime(300);
    expect(loadFn).toHaveBeenCalledTimes(2);
    expect(bus.getSubscriptionCount()).toBe(0);
  });

  it('keeps the last data after a failed refresh and accepts the next successful read', async () => {
    const loadFn = vi.fn(async () => [{ id: 'initial' }]);
    const { result } = renderBoard(loadFn);
    await waitFor(() => expect(result.current.loading).toBe(false));
    loadFn.mockRejectedValueOnce(new Error('Disconnected')).mockResolvedValueOnce([{ id: 'recovered' }]);
    await act(() => result.current.refetch());
    expect(result.current.data).toEqual([{ id: 'initial' }]);
    await act(() => result.current.refetch());
    expect(result.current.data).toEqual([{ id: 'recovered' }]);
  });

  it('does not let an older request overwrite newer board data', async () => {
    const older = deferred<Array<{ id: string }>>();
    const newer = deferred<Array<{ id: string }>>();
    const loadFn = vi.fn().mockReturnValueOnce(older.promise).mockReturnValueOnce(newer.promise);
    const { result } = renderBoard(loadFn);

    expect(loadFn).toHaveBeenCalledOnce();
    act(() => {
      result.current.refetch();
    });
    expect(loadFn).toHaveBeenCalledTimes(2);

    await act(async () => {
      newer.resolve([{ id: 'newer' }]);
      await newer.promise;
    });
    expect(result.current.data).toEqual([{ id: 'newer' }]);

    await act(async () => {
      older.resolve([{ id: 'older' }]);
      await older.promise;
    });
    expect(result.current.data).toEqual([{ id: 'newer' }]);
  });
});
