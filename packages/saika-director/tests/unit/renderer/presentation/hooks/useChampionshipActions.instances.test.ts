import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChampionshipActions } from '@/renderer/presentation/hooks/useChampionshipActions';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { championshipService } from '@/renderer/services';
import type { ChampionshipDetailDto } from '@/shared/ipc/contracts';

import { ok } from '../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () => (await import('../../../../helpers/renderer/mockServices')).mockServices());

const detail: ChampionshipDetailDto = {
  id: 'c-1',
  name: 'National Championship',
  date: '2026-08-27',
  venue: 'Tokyo',
  createdAt: '2026-01-01T00:00:00Z',
  events: [],
};

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((settle) => {
    resolve = settle;
  });
  return { promise, resolve };
}

describe('useChampionshipActions instances sharing the championship store', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChampionshipStore.getState().reset();
  });

  it('drops a detail read of one instance when another instance deletes the selected championship', async () => {
    useChampionshipStore.getState().setSelectedChampionship(detail);
    const pending = deferred<ReturnType<typeof ok<ChampionshipDetailDto>>>();
    vi.mocked(championshipService.getDetail).mockReturnValueOnce(pending.promise);
    vi.mocked(championshipService.delete).mockResolvedValue({ success: true });
    vi.mocked(championshipService.getAll).mockResolvedValue(ok({ championships: [] }));
    const { result: screenActions } = renderHook(() => useChampionshipActions());
    const { result: listActions } = renderHook(() => useChampionshipActions());

    const opening = screenActions.current.loadChampionshipDetail('c-1');
    await act(() => listActions.current.deleteChampionship('c-1'));
    expect(useChampionshipStore.getState().selectedChampionship).toBeNull();

    await act(async () => {
      pending.resolve(ok(detail));
      await opening;
    });

    expect(useChampionshipStore.getState().selectedChampionship).toBeNull();
  });
});
