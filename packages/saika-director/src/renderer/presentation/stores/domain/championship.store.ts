import { create } from 'zustand';
import type {
  ChampionshipDto,
  ChampionshipDetailDto,
  ParticipantDto,
  FiringPointAssignmentDto,
} from '@/shared/ipc/contracts';

/** The slices that reads fill: the list, the selected championship's details and the selected event's entries. */
export type ChampionshipReadSlice = 'list' | 'detail' | 'participants' | 'firingPointAssignments';

interface ChampionshipState {
  championships: ChampionshipDto[];
  selectedChampionship: ChampionshipDetailDto | null;
  selectedEventId: string | null;
  participants: ParticipantDto[];
  firingPointAssignments: FiringPointAssignmentDto[];
  /**
   * The newest request of each slice. Every hook that reads or changes a slice shares it, so a reply stores its data
   * only while no later request of the slice, from any screen, started.
   */
  requests: Readonly<Record<ChampionshipReadSlice, number>>;

  /** Starts a request of `slice`, which makes the earlier requests of the slice stale, and returns its number. */
  startRequest: (slice: ChampionshipReadSlice) => number;
  setChampionships: (championships: ChampionshipDto[]) => void;
  setSelectedChampionship: (championship: ChampionshipDetailDto | null) => void;
  setSelectedEventId: (eventId: string | null) => void;
  setParticipants: (participants: ParticipantDto[]) => void;
  setFiringPointAssignments: (assignments: FiringPointAssignmentDto[]) => void;
  reset: () => void;
}

const initialState = {
  championships: [] as ChampionshipDto[],
  selectedChampionship: null as ChampionshipDetailDto | null,
  selectedEventId: null as string | null,
  participants: [] as ParticipantDto[],
  firingPointAssignments: [] as FiringPointAssignmentDto[],
};

const noRequests: Record<ChampionshipReadSlice, number> = {
  list: 0,
  detail: 0,
  participants: 0,
  firingPointAssignments: 0,
};

export const useChampionshipStore = create<ChampionshipState>((set, get) => ({
  ...initialState,
  requests: noRequests,
  startRequest: (slice) => {
    const request = get().requests[slice] + 1;
    set((state) => ({ requests: { ...state.requests, [slice]: request } }));
    return request;
  },
  setChampionships: (championships) => set({ championships }),
  setSelectedChampionship: (championship) =>
    set((state) => {
      const selectedEventStillExists =
        championship !== null &&
        state.selectedChampionship?.id === championship.id &&
        state.selectedEventId !== null &&
        championship.events.some((event) => event.id === state.selectedEventId);

      if (selectedEventStillExists) {
        return { selectedChampionship: championship };
      }

      return {
        selectedChampionship: championship,
        selectedEventId: null,
        participants: [],
        firingPointAssignments: [],
      };
    }),
  setSelectedEventId: (eventId) =>
    set((state) => {
      if (state.selectedEventId === eventId) return state;
      return {
        selectedEventId: eventId,
        participants: [],
        firingPointAssignments: [],
      };
    }),
  setParticipants: (participants) => set({ participants }),
  setFiringPointAssignments: (assignments) => set({ firingPointAssignments: assignments }),
  // Requests that started before the reset are stale afterwards, so the numbers keep counting.
  reset: () =>
    set((state) => ({
      ...initialState,
      requests: {
        list: state.requests.list + 1,
        detail: state.requests.detail + 1,
        participants: state.requests.participants + 1,
        firingPointAssignments: state.requests.firingPointAssignments + 1,
      },
    })),
}));
