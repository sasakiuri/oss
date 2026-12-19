import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChampionshipScreenCommands } from '@/renderer/presentation/features/championship/useChampionshipScreenCommands';
import { useChampionshipList } from '@/renderer/presentation/features/championship/useChampionshipList';
import { useChampionshipActions } from '@/renderer/presentation/hooks/useChampionshipActions';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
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

describe('championship store readers on two screens', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useChampionshipStore.getState().reset();
  });

  it('keeps the latest save across screens even when an earlier read returns after reselecting the event', async () => {
    const pending = deferred<Awaited<ReturnType<typeof championshipService.getParticipants>>>();
    vi.mocked(championshipService.getParticipants).mockReturnValueOnce(pending.promise);
    const saved = { id: 'player', playerName: 'Kim', affiliation: 'Club', logoPath: null, sortOrder: 0 };
    vi.mocked(championshipService.saveParticipants).mockResolvedValueOnce(ok({ participants: [saved] }));
    const { result: first } = renderHook(() => useChampionshipActions());
    const { result: second } = renderHook(() => useChampionshipActions());
    first.current.setSelectedEventId('event-1');
    const stale = first.current.loadParticipants('event-1');
    second.current.setSelectedEventId('event-2');
    second.current.setSelectedEventId('event-1');
    await act(async () => {
      await second.current.saveParticipants({
        eventId: 'event-1',
        participants: [{ id: saved.id, playerName: saved.playerName, affiliation: saved.affiliation }],
      });
      pending.resolve(ok({ participants: [] }));
      await stale;
    });
    expect(useChampionshipStore.getState().participants).toEqual([saved]);
  });

  it.each(['creation', 'refresh'])(
    'leaves another screen selection intact on unmount during event %s',
    async (phase) => {
      const created = deferred<Awaited<ReturnType<typeof championshipService.createEvent>>>();
      const refreshed = deferred<Awaited<ReturnType<typeof championshipService.getDetail>>>();
      vi.mocked(championshipService.createEvent).mockReturnValueOnce(created.promise);
      vi.mocked(championshipService.getDetail).mockReturnValue(refreshed.promise);
      vi.mocked(championshipService.getParticipants).mockResolvedValue(ok({ participants: [] }));
      vi.mocked(championshipService.getFiringPointAssignments).mockResolvedValue(ok({ assignments: [] }));
      const navigation = {
        showList: vi.fn(),
        showDetail: vi.fn(),
        closeChampionshipEdit: vi.fn(),
        hideEventForm: vi.fn(),
        closeEventForm: vi.fn(),
      };
      const { result, unmount } = renderHook(() =>
        useChampionshipScreenCommands({
          actions: useChampionshipActions(),
          selectedChampionship: detail,
          selectedEventId: null,
          participants: [],
          editTarget: null,
          editEventTarget: null,
          navigation,
        }),
      );
      const operation = result.current.submitNewEvent({ name: 'BR60S', eventType: 'BR60S' });
      if (phase === 'refresh') {
        await act(async () => created.resolve(ok('new-event')));
      }
      expect(vi.mocked(championshipService.getDetail).mock.calls).toEqual(
        phase === 'refresh' ? [[{ id: detail.id }]] : [],
      );
      unmount();
      const store = useChampionshipStore.getState();
      store.setSelectedEventId('other-event');
      store.setParticipants([{ id: 'p', playerName: 'Kim', affiliation: 'Club', logoPath: null, sortOrder: 0 }]);
      const before = useChampionshipStore.getState();
      await act(async () => {
        if (phase === 'creation') created.resolve(ok('new-event'));
        refreshed.resolve(ok(detail));
        await operation;
      });
      const after = useChampionshipStore.getState();
      expect(after.selectedEventId).toEqual(before.selectedEventId);
      expect(after.participants).toEqual(before.participants);
      expect(after.requests).toEqual(before.requests);
      expect(navigation.hideEventForm).not.toHaveBeenCalled();
    },
  );

  it('keeps the newer list when another screen receives an earlier list late', async () => {
    const pending = deferred<Awaited<ReturnType<typeof championshipService.getAll>>>();
    vi.mocked(championshipService.getAll)
      .mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(ok({ championships: [] }));
    const { result: first } = renderHook(() => useChampionshipActions());
    const { result: second } = renderHook(() => useChampionshipActions());
    const oldRead = first.current.loadChampionships();
    await act(async () => {
      await second.current.loadChampionships();
    });
    await act(async () => {
      pending.resolve(ok({ championships: [detail] }));
      await oldRead;
    });
    expect(useChampionshipStore.getState().championships).toEqual([]);
  });

  it('drops a detail read of one instance when another instance deletes the selected championship', async () => {
    useChampionshipStore.getState().setSelectedChampionship(detail);
    const pending = deferred<ReturnType<typeof ok<ChampionshipDetailDto>>>();
    vi.mocked(championshipService.getDetail).mockReturnValueOnce(pending.promise);
    vi.mocked(championshipService.delete).mockResolvedValue({ success: true });
    vi.mocked(championshipService.getAll).mockResolvedValue(ok({ championships: [] }));
    const { result: screenActions } = renderHook(() => useChampionshipActions());
    const { result: list } = renderHook(() => useChampionshipList());

    const opening = screenActions.current.loadChampionshipDetail('c-1');
    const deleting = list.current.confirmAndDelete('c-1');
    await waitFor(() => expect(useConfirmDialogStore.getState().isOpen).toBe(true));
    useConfirmDialogStore.getState().handleConfirm();
    await act(() => deleting);
    expect(useChampionshipStore.getState().selectedChampionship).toBeNull();

    await act(async () => {
      pending.resolve(ok(detail));
      await opening;
    });

    expect(useChampionshipStore.getState().selectedChampionship).toBeNull();
  });
});
