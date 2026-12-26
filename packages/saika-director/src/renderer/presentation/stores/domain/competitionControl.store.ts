// SPDX-License-Identifier: Apache-2.0
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

export interface ChampionshipResultContext {
  eventId: string;
  relayNumber: number;
}

export interface PendingRelay extends ChampionshipResultContext {
  championshipId: string;
}

interface CompetitionControlState {
  singleOperator: boolean;
  setSingleOperator: (enabled: boolean) => void;
  pendingRelays: Record<string, PendingRelay>;
  beginRelay: (competitionId: string, context: PendingRelay) => void;
  resultContexts: Record<string, ChampionshipResultContext>;
  getResultContext: (competitionId: string) => ChampionshipResultContext | null;
  setResultContext: (competitionId: string, context: ChampionshipResultContext) => void;
  clearResultContext: (competitionId: string) => void;
  reset: () => void;
}

function withoutCompetition<T>(contexts: Record<string, T>, competitionId: string) {
  const next = { ...contexts };
  delete next[competitionId];
  return next;
}

const initialState = { singleOperator: false, resultContexts: {}, pendingRelays: {} };

export const useCompetitionControlStore = create<CompetitionControlState>()(
  persist(
    (set, get) => ({
      ...initialState,
      setSingleOperator: (singleOperator) => set({ singleOperator }),
      beginRelay: (competitionId, context) =>
        set((state) => ({ pendingRelays: { ...state.pendingRelays, [competitionId]: context } })),
      getResultContext: (competitionId) => get().resultContexts[competitionId] ?? null,
      setResultContext: (competitionId, context) =>
        set((state) => ({
          resultContexts: { ...state.resultContexts, [competitionId]: context },
          pendingRelays: withoutCompetition(state.pendingRelays, competitionId),
        })),
      clearResultContext: (competitionId) =>
        set((state) => ({
          resultContexts: withoutCompetition(state.resultContexts, competitionId),
          pendingRelays: withoutCompetition(state.pendingRelays, competitionId),
        })),
      reset: () => set(initialState),
    }),
    { name: 'saika-director-competition-control' },
  ),
);
