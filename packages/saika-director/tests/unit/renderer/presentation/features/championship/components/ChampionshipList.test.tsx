// SPDX-License-Identifier: Apache-2.0
import { championshipService } from '@/renderer/services';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { loadChampionships, setSelectedChampionship } = vi.hoisted(() => ({
  loadChampionships: vi.fn(),
  setSelectedChampionship: vi.fn(),
}));

vi.mock('@/renderer/presentation/hooks/useChampionshipActions', () => ({
  useChampionshipActions: () => ({ loadChampionships, setSelectedChampionship }),
}));

vi.mock('@/renderer/services', async () =>
  (await import('../../../../../../helpers/renderer/mockServices')).mockServices(),
);
const { delete: deleteChampionship } = vi.mocked(championshipService, true);

import { ChampionshipList } from '@/renderer/presentation/features/championship/components/ChampionshipList';
import { useChampionshipStore } from '@/renderer/presentation/stores/domain/championship.store';
import { useConfirmDialogStore } from '@/renderer/presentation/stores/ui/confirmDialog.store';
import { useNotificationStore } from '@/renderer/presentation/stores/ui/notifications.store';
import { fail, ok } from '../../../../../../helpers/renderer/serviceResponses';

const CHAMPIONSHIP_ID = '11111111-1111-4111-8111-111111111111';

function notifications() {
  return useNotificationStore.getState().notifications.map(({ type, message }) => [type, message]);
}

async function requestDelete(confirmed: boolean) {
  render(
    <ChampionshipList onOpenBallotDesk={vi.fn()} onOpenReceiptDesk={vi.fn()} onSelect={vi.fn()} onCreate={vi.fn()} />,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Delete Spring Cup' }));
  await waitFor(() => expect(useConfirmDialogStore.getState().message).toBe('Delete this championship?'));
  if (confirmed) useConfirmDialogStore.getState().handleConfirm();
  else useConfirmDialogStore.getState().handleCancel();
}

describe('ChampionshipList', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useNotificationStore.setState({ notifications: [] });
    loadChampionships.mockResolvedValue(ok({ championships: [] }));
    useChampionshipStore.setState({
      championships: [{ id: CHAMPIONSHIP_ID, name: 'Spring Cup', date: '2026-03-01', venue: 'Main range' }],
      selectedChampionship: null,
    } as never);
  });

  it('deletes a championship after confirmation without a notification', async () => {
    deleteChampionship.mockResolvedValue({ success: true });
    await requestDelete(true);
    await waitFor(() => expect(deleteChampionship).toHaveBeenCalledExactlyOnceWith({ id: CHAMPIONSHIP_ID }));
    await waitFor(() => expect(loadChampionships).toHaveBeenCalledTimes(2));
    expect(setSelectedChampionship).not.toHaveBeenCalled();
    expect(notifications()).toEqual([]);
  });

  it('reads the list again after a deletion, clears the deleted selection and reports a failed read', async () => {
    useChampionshipStore.setState({ selectedChampionship: { id: CHAMPIONSHIP_ID } } as never);
    deleteChampionship.mockResolvedValue({ success: true });
    await requestDelete(false);
    loadChampionships.mockRejectedValue(new Error('Director database is busy'));
    fireEvent.click(screen.getByRole('button', { name: 'Delete Spring Cup' }));
    await waitFor(() => expect(useConfirmDialogStore.getState().isOpen).toBe(true));
    useConfirmDialogStore.getState().handleConfirm();
    await waitFor(() => expect(setSelectedChampionship).toHaveBeenCalledExactlyOnceWith(null));
    expect(notifications()).toEqual([
      ['error', 'The championship was deleted, but refreshing the list failed: Director database is busy'],
    ]);
  });

  it('does not delete when the confirmation is cancelled', async () => {
    await requestDelete(false);
    await waitFor(() => expect(useConfirmDialogStore.getState().isOpen).toBe(false));
    expect(deleteChampionship).not.toHaveBeenCalled();
  });

  it.each([
    ['a failed response', () => deleteChampionship.mockResolvedValue(fail('In use')), 'In use'],
    [
      'a failed response without an error',
      () => deleteChampionship.mockResolvedValue({ success: false }),
      'Failed to delete the championship',
    ],
    ['a rejected error', () => deleteChampionship.mockRejectedValue(new Error('offline')), 'offline'],
    ['a rejected value', () => deleteChampionship.mockRejectedValue('offline'), 'Failed to delete the championship'],
  ])('reports %s while deleting', async (_case, arrange, message) => {
    arrange();
    await requestDelete(true);
    await waitFor(() => expect(notifications()).toEqual([['error', message]]));
  });

  it('reports a rejected initial championship list read instead of leaving an unhandled rejection', async () => {
    loadChampionships.mockRejectedValueOnce(new Error('IPC unavailable'));
    render(
      <ChampionshipList onOpenBallotDesk={vi.fn()} onOpenReceiptDesk={vi.fn()} onSelect={vi.fn()} onCreate={vi.fn()} />,
    );
    await waitFor(() => expect(notifications()).toEqual([['error', 'IPC unavailable']]));
  });
});
