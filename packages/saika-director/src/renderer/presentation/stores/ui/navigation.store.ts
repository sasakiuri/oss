import { create } from 'zustand';

export type ActiveScreen = 'tournament' | 'control' | 'examinations' | 'interruptions' | 'settings';

interface NavigationState {
  activeScreen: ActiveScreen;
  resultsEventId: string | null;
  openEventResults: (eventId: string) => void;
  setActiveScreen: (screen: ActiveScreen) => void;
}

export const useNavigationStore = create<NavigationState>((set) => ({
  activeScreen: 'control',
  resultsEventId: null,
  openEventResults: (resultsEventId) => set({ activeScreen: 'tournament', resultsEventId }),
  setActiveScreen: (screen) => set({ activeScreen: screen, resultsEventId: null }),
}));
