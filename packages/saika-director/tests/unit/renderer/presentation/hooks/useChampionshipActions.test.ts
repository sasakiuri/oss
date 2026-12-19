import { championshipService } from '@/renderer/services';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';

const mockStoreState = vi.hoisted(() => {
  const state = {
    setChampionships: vi.fn(),
    setSelectedChampionship: vi.fn(),
    setSelectedEventId: vi.fn(),
    setParticipants: vi.fn(),
    setFiringPointAssignments: vi.fn(),
    reset: vi.fn(),
    selectedChampionship: null as { id: string } | null,
    selectedEventId: null as string | null,
    requests: { detail: 0, participants: 0, firingPointAssignments: 0 } as Record<string, number>,
    startRequest: (slice: string) => {
      state.requests = { ...state.requests, [slice]: (state.requests[slice] ?? 0) + 1 };
      return state.requests[slice]!;
    },
  };
  return state;
});

// --- Mock: Logger ---
vi.mock('@/shared/logging', () => ({
  Logger: {
    create: () => ({
      debug: vi.fn(),
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      logError: vi.fn(),
      userAction: vi.fn(),
      startTimer: vi.fn(),
    }),
  },
}));

// --- Mock: Store ---
vi.mock('@/renderer/presentation/stores/domain/championship.store', () => {
  const mockUseChampionshipStore = Object.assign(
    (selector: (state: typeof mockStoreState) => unknown) => selector(mockStoreState),
    { getState: () => mockStoreState },
  );
  return { useChampionshipStore: mockUseChampionshipStore };
});

// --- Mock: Service ---
vi.mock('@/renderer/services', async () => (await import('../../../../helpers/renderer/mockServices')).mockServices());
const {
  getAll: mockGetChampionships,
  getDetail: mockGetChampionshipDetail,
  getParticipants: mockGetParticipants,
  getFiringPointAssignments: mockGetFiringPointAssignments,
  saveParticipants: mockSaveParticipants,
  saveFiringPointAssignments: mockSaveFiringPointAssignments,
} = vi.mocked(championshipService, true);

import { useChampionshipActions } from '@/renderer/presentation/hooks/useChampionshipActions';
import { ok } from '../../../../helpers/renderer/serviceResponses';

const championship = {
  id: 'c-1',
  name: 'National Championship',
  date: '2026-08-28',
  venue: 'Range',
  createdAt: '2026-08-10T10:00:00Z',
};
const participant = { id: 'p-1', playerName: 'Alex Smith', affiliation: 'East', logoPath: null, sortOrder: 0 };

describe('useChampionshipActions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreState.selectedChampionship = null;
    mockStoreState.selectedEventId = null;
  });

  describe('loadChampionships', () => {
    it('calls the service and updates the store', async () => {
      const championships = [championship];
      mockGetChampionships.mockResolvedValue(ok({ championships }));

      const { result } = renderHook(() => useChampionshipActions());

      await act(async () => {
        await result.current.loadChampionships();
      });

      expect(mockGetChampionships).toHaveBeenCalledOnce();
      expect(mockStoreState.setChampionships).toHaveBeenCalledWith(championships);
    });
  });

  describe('loadChampionshipDetail', () => {
    it('calls the service by ID and updates the store', async () => {
      const detail = { ...championship, events: [] };
      mockGetChampionshipDetail.mockResolvedValue(ok(detail));

      const { result } = renderHook(() => useChampionshipActions());

      await act(async () => {
        await result.current.loadChampionshipDetail('c-1');
      });

      expect(mockGetChampionshipDetail).toHaveBeenCalledWith({ id: 'c-1' });
      expect(mockStoreState.setSelectedChampionship).toHaveBeenCalledWith(detail);
    });

    it('discards a stale response received after clearing the selection', async () => {
      let resolveRequest!: (value: Awaited<ReturnType<typeof mockGetChampionshipDetail>>) => void;
      mockGetChampionshipDetail.mockReturnValue(
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
      );
      const { result } = renderHook(() => useChampionshipActions());
      const request = result.current.loadChampionshipDetail('c-1');

      act(() => result.current.setSelectedChampionship(null));
      await act(async () => {
        resolveRequest(ok({ ...championship, name: 'Stale Championship', events: [] }));
        await request;
      });

      expect(mockStoreState.setSelectedChampionship).toHaveBeenCalledExactlyOnceWith(null);
    });

    it('does not apply a response received after unmounting', async () => {
      let resolveRequest!: (value: Awaited<ReturnType<typeof mockGetChampionshipDetail>>) => void;
      mockGetChampionshipDetail.mockReturnValue(
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
      );
      const { result, unmount } = renderHook(() => useChampionshipActions());
      const request = result.current.loadChampionshipDetail('c-1');

      unmount();
      await act(async () => {
        resolveRequest(ok({ ...championship, name: 'Stale Championship', events: [] }));
        await request;
      });

      expect(mockStoreState.setSelectedChampionship).not.toHaveBeenCalled();
    });
  });

  describe('loadParticipants', () => {
    it('calls the service by eventId and updates the store', async () => {
      const participants = [participant];
      mockGetParticipants.mockResolvedValue(ok({ participants }));
      mockStoreState.selectedEventId = 'event-1';

      const { result } = renderHook(() => useChampionshipActions());

      await act(async () => {
        await result.current.loadParticipants('event-1');
      });

      expect(mockGetParticipants).toHaveBeenCalledWith({ eventId: 'event-1' });
      expect(mockStoreState.setParticipants).toHaveBeenCalledWith(participants);
    });

    it('discards a stale participant response after the selected event changes', async () => {
      let resolveRequest!: (value: Awaited<ReturnType<typeof mockGetParticipants>>) => void;
      mockStoreState.selectedEventId = 'event-1';
      mockGetParticipants.mockReturnValue(
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
      );
      const { result } = renderHook(() => useChampionshipActions());
      const request = result.current.loadParticipants('event-1');

      mockStoreState.selectedEventId = 'event-2';
      await act(async () => {
        resolveRequest(ok({ participants: [{ ...participant, id: 'old' }] }));
        await request;
      });

      expect(mockStoreState.setParticipants).not.toHaveBeenCalled();
    });
  });

  describe('loadFiringPointAssignments', () => {
    it('discards a stale assignment response after the selected event changes', async () => {
      let resolveRequest!: (value: Awaited<ReturnType<typeof mockGetFiringPointAssignments>>) => void;
      mockStoreState.selectedEventId = 'event-1';
      mockGetFiringPointAssignments.mockReturnValue(
        new Promise((resolve) => {
          resolveRequest = resolve;
        }),
      );
      const { result } = renderHook(() => useChampionshipActions());
      const request = result.current.loadFiringPointAssignments('event-1');

      mockStoreState.selectedEventId = 'event-2';
      await act(async () => {
        resolveRequest(
          ok({ assignments: [{ id: 'old', relayNumber: 1, firingPointNumber: 1, participantId: participant.id }] }),
        );
        await request;
      });

      expect(mockStoreState.setFiringPointAssignments).not.toHaveBeenCalled();
    });
  });

  describe('saveParticipants', () => {
    it('stores participants returned by a successful command', async () => {
      const participants = [participant];
      mockStoreState.selectedEventId = 'event-1';
      mockSaveParticipants.mockResolvedValue(ok({ participants }));

      const payload = { eventId: 'event-1', participants: [{ playerName: 'Alex Smith', affiliation: 'East' }] };
      const { result } = renderHook(() => useChampionshipActions());

      await act(async () => {
        await result.current.saveParticipants(payload);
      });

      expect(mockSaveParticipants).toHaveBeenCalledWith(payload);
      expect(mockStoreState.setParticipants).toHaveBeenCalledWith(participants);
      expect(mockGetParticipants).not.toHaveBeenCalled();
    });
  });

  describe('saveFiringPointAssignments', () => {
    it('stores firing-point assignments returned by a successful command', async () => {
      const assignments = [{ id: 'a-1', relayNumber: 1, firingPointNumber: 1, participantId: 'p-1' }];
      mockStoreState.selectedEventId = 'event-1';
      mockSaveFiringPointAssignments.mockResolvedValue(ok({ assignments }));

      const payload = {
        eventId: 'event-1',
        assignments: [{ relayNumber: 1, firingPointNumber: 1, participantId: 'p-1' }],
      };
      const { result } = renderHook(() => useChampionshipActions());

      await act(async () => {
        await result.current.saveFiringPointAssignments(payload);
      });

      expect(mockSaveFiringPointAssignments).toHaveBeenCalledWith(payload);
      expect(mockStoreState.setFiringPointAssignments).toHaveBeenCalledWith(assignments);
      expect(mockGetFiringPointAssignments).not.toHaveBeenCalled();
    });
  });

  describe('Store actions', () => {
    it('returns the expected store actions', () => {
      const { result } = renderHook(() => useChampionshipActions());

      act(() => result.current.setSelectedChampionship(null));
      expect(mockStoreState.setSelectedChampionship).toHaveBeenCalledWith(null);
      expect(result.current.setSelectedEventId).toBe(mockStoreState.setSelectedEventId);
      expect(result.current.setParticipants).toBe(mockStoreState.setParticipants);
      expect(result.current.setFiringPointAssignments).toBe(mockStoreState.setFiringPointAssignments);
      expect(result.current.reset).toBe(mockStoreState.reset);
    });
  });
});
