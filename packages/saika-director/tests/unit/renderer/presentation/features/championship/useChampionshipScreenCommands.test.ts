import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useChampionshipScreenCommands } from '@/renderer/presentation/features/championship/useChampionshipScreenCommands';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { championshipService } from '@/renderer/services';
import type { ChampionshipDetailDto, ChampionshipDto, EventDto } from '@/shared/ipc/contracts';

import { fail, ok } from '../../../../../helpers/renderer/serviceResponses';

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../helpers/renderer/mockServices')).mockServices(),
);

const championship: ChampionshipDetailDto = {
  id: 'c-1',
  name: 'Cup',
  date: '2026-03-01',
  venue: 'Tokyo',
  createdAt: '2026-01-01T00:00:00.000Z',
  events: [{ id: 'event-1', name: 'BR60S', eventType: 'BR60S', round: 'Qualification', sortOrder: 0 }],
};
const fields = { name: 'Cup', venue: 'Tokyo', date: '2026-03-01' };

const actions = {
  loadChampionships: vi.fn(),
  loadChampionshipDetail: vi.fn(),
  loadParticipants: vi.fn(),
  loadFiringPointAssignments: vi.fn(),
  saveParticipants: vi.fn(),
  saveFiringPointAssignments: vi.fn(),
  setSelectedEventId: vi.fn(),
};
const navigation = {
  showList: vi.fn(),
  showDetail: vi.fn(),
  closeChampionshipEdit: vi.fn(),
  hideEventForm: vi.fn(),
  closeEventForm: vi.fn(),
};

function renderCommands({
  selectedChampionship = championship as ChampionshipDetailDto | null,
  editTarget = null as ChampionshipDto | null,
  editEventTarget = null as EventDto | null,
} = {}) {
  return renderHook(() =>
    useChampionshipScreenCommands({
      actions,
      selectedChampionship,
      selectedEventId: null,
      participants: [],
      editTarget,
      editEventTarget,
      navigation,
    }),
  ).result;
}

const notifications = () =>
  useNotificationStore.getState().notifications.map(({ type, message }) => ({ type, message }));

describe('useChampionshipScreenCommands', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationStore.setState({ notifications: [] });
    actions.loadChampionships.mockResolvedValue(ok({ championships: [] }));
    actions.loadChampionshipDetail.mockResolvedValue(ok(championship));
  });

  describe('reading again after a command', () => {
    it('reads the list after a created championship and reports a rejected read on its own', async () => {
      vi.mocked(championshipService.create).mockResolvedValue(ok('c-new'));
      actions.loadChampionships.mockRejectedValue(new Error('Director database is busy'));
      const commands = renderCommands();

      await act(() => commands.current.submitNewChampionship(fields));

      expect(championshipService.create).toHaveBeenCalledWith(fields);
      expect(actions.loadChampionships).toHaveBeenCalledOnce();
      expect(navigation.showList).toHaveBeenCalledOnce();
      expect(notifications()).toEqual([
        {
          type: 'error',
          message: 'The championship was created, but refreshing the list failed: Director database is busy',
        },
      ]);
    });

    it('reads nothing after a failed creation and reports nothing extra after a successful read', async () => {
      vi.mocked(championshipService.create).mockResolvedValueOnce(fail('Name required'));
      const commands = renderCommands();
      await act(() => commands.current.submitNewChampionship(fields));
      expect(actions.loadChampionships).not.toHaveBeenCalled();
      expect(notifications()).toEqual([{ type: 'error', message: 'Name required' }]);

      useNotificationStore.setState({ notifications: [] });
      vi.mocked(championshipService.create).mockResolvedValueOnce(ok('c-new'));
      await act(() => commands.current.submitNewChampionship(fields));
      expect(actions.loadChampionships).toHaveBeenCalledOnce();
      expect(notifications()).toEqual([]);
    });

    it('reads the list and the selected championship after an update and reports a failed read', async () => {
      vi.mocked(championshipService.update).mockResolvedValue({ success: true });
      actions.loadChampionshipDetail.mockResolvedValue(fail('Gone', 'E'));
      const commands = renderCommands({ editTarget: championship });

      await act(() => commands.current.submitChampionshipEdit(fields));

      expect(championshipService.update).toHaveBeenCalledWith({ id: 'c-1', ...fields });
      expect(actions.loadChampionships).toHaveBeenCalledOnce();
      expect(actions.loadChampionshipDetail).toHaveBeenCalledWith('c-1');
      expect(navigation.closeChampionshipEdit).toHaveBeenCalledOnce();
      expect(notifications()).toEqual([
        { type: 'error', message: 'The championship was updated, but refreshing it failed: Gone' },
      ]);
    });

    it('reads the championship after an added event', async () => {
      vi.mocked(championshipService.createEvent).mockResolvedValue(ok('event-new'));
      actions.loadParticipants.mockResolvedValue(ok({ participants: [] }));
      actions.loadFiringPointAssignments.mockResolvedValue(ok({ assignments: [] }));
      const commands = renderCommands();

      await act(() => commands.current.submitNewEvent({ name: 'BR60S', eventType: 'BR60S' }));

      expect(championshipService.createEvent).toHaveBeenCalledWith({
        championshipId: 'c-1',
        name: 'BR60S',
        eventType: 'BR60S',
      });
      expect(actions.loadChampionshipDetail).toHaveBeenCalledWith('c-1');
      expect(actions.setSelectedEventId).toHaveBeenCalledWith('event-new');
    });

    it('reads the selected championship after a deleted event and reports a rejected read', async () => {
      vi.mocked(championshipService.deleteEvent).mockResolvedValue({ success: true });
      actions.loadChampionshipDetail.mockRejectedValue(new Error('Director database is busy'));
      const commands = renderCommands();

      const deleting = commands.current.confirmAndDeleteEvent('event-1');
      await waitFor(() => expect(useConfirmDialogStore.getState().isOpen).toBe(true));
      useConfirmDialogStore.getState().handleConfirm();
      await act(() => deleting);

      expect(championshipService.deleteEvent).toHaveBeenCalledWith({ id: 'event-1' });
      expect(actions.loadChampionshipDetail).toHaveBeenCalledWith('c-1');
      expect(notifications()).toEqual([
        {
          type: 'error',
          message: 'The event was deleted, but refreshing the championship failed: Director database is busy',
        },
      ]);
    });
  });
});
