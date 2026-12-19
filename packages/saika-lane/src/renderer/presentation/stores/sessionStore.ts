// SPDX-License-Identifier: MIT

import { create } from 'zustand';

import type { Discipline, SessionMode, ShotDto, NullifiedExtraDto } from '@/shared/ipc/contracts';

/** Merge a history reply with live deliveries without duplicating shot IDs. */
export function mergeShots(history: readonly ShotDto[], live: readonly ShotDto[]): ShotDto[] {
  return [...new Map([...history, ...live].map((shot) => [shot.id, shot])).values()].sort(
    (left, right) => left.shotNumber - right.shotNumber,
  );
}

interface SessionState {
  /** Current session ID (null when no session is active) */
  currentSessionId: string | null;
  mode: SessionMode;
  /** The running session's discipline (null before a session starts) */
  discipline: Discipline | null;
  shots: ShotDto[];
  nullifiedExtras: NullifiedExtraDto[];
  recordingError: string | null;
  targetResetError: string | null;
  nullificationMessage: string | null;
  /** First shot index of the current preparation or locally started series. */
  currentSeriesStartIndex: number;
  /** Shot indices where Preparation display shot numbers are initialized */
  preparationShotNumberResetIndices: number[];
}

interface SessionActions {
  setSessionId: (sessionId: string | null) => void;

  setMode: (mode: SessionMode) => void;

  setDiscipline: (discipline: Discipline | null) => void;

  addShot: (shot: ShotDto) => void;

  setShots: (shots: ShotDto[]) => void;

  setCurrentSeriesStartIndex: (index: number) => void;

  /** Shows the nullified extra shot of the current session: the commanded Sighting reset or its failure. */
  applyPositionExtraNullified: (event: { sessionId: string; resetError?: string }) => void;

  /** Clears the nullification notice once the competition progress moved on. */
  clearNullificationMessage: () => void;

  /** Clears the nullification notice and a failed reset once a target mode selection succeeded. */
  clearTargetResetNotice: () => void;

  /** Shows why main could not apply a recorded shot to the competition progress. */
  setRecordingError: (message: string) => void;

  /** Applies a history reply of `sessionId` while it is current; revised shots come from storage and other live shots are kept. */
  applyShotHistory: (
    sessionId: string,
    history: { shots: ShotDto[]; nullifiedExtras: NullifiedExtraDto[] },
    revised?: ReadonlySet<string>,
  ) => void;

  /**
   * Restores the session main runs after startup; shots of the same session that arrived live are kept.
   */
  restore: (session: {
    sessionId: string;
    discipline: Discipline;
    mode: SessionMode;
    shots: ShotDto[];
    nullifiedExtras: NullifiedExtraDto[];
    currentSeriesStartIndex: number;
  }) => void;

  /**
   * Mark the current shot position as a Preparation display shot number reset.
   */
  markPreparationShotNumberReset: () => void;

  /**
   * Clear shooting data while preserving the active session context.
   */
  clearSessionData: () => void;

  /**
   * Reset session (restore to initial state)
   */
  resetSession: () => void;
}

const initialState: SessionState = {
  currentSessionId: null,
  mode: 'SIGHTING',
  discipline: null,
  shots: [],
  nullifiedExtras: [],
  recordingError: null,
  targetResetError: null,
  nullificationMessage: null,
  currentSeriesStartIndex: 0,
  preparationShotNumberResetIndices: [],
};

export const useSessionStore = create<SessionState & SessionActions>((set) => ({
  ...initialState,

  setSessionId: (sessionId) => {
    set((state) =>
      state.currentSessionId === sessionId
        ? {}
        : {
            currentSessionId: sessionId,
            nullifiedExtras: [],
            recordingError: null,
            targetResetError: null,
            nullificationMessage: null,
          },
    );
  },

  setMode: (mode) => {
    set({ mode });
  },

  setDiscipline: (discipline) => {
    set({ discipline });
  },

  addShot: (shot) => {
    set((state) => ({
      shots: mergeShots(state.shots, [shot]),
    }));
  },

  setShots: (shots) => {
    set({
      shots: [...shots], // Create a new array to preserve immutability
    });
  },

  setCurrentSeriesStartIndex: (currentSeriesStartIndex) => set({ currentSeriesStartIndex }),

  applyPositionExtraNullified: ({ sessionId, resetError }) =>
    set((state) =>
      state.currentSessionId === sessionId
        ? {
            nullificationMessage: resetError ? null : 'Extra shot nullified. Target reset to Sighting.',
            targetResetError: resetError ?? null,
          }
        : {},
    ),

  clearNullificationMessage: () => set({ nullificationMessage: null }),

  clearTargetResetNotice: () => set({ nullificationMessage: null, targetResetError: null }),

  setRecordingError: (recordingError) => set({ recordingError }),

  applyShotHistory: (sessionId, history, revised) =>
    set((state) =>
      state.currentSessionId === sessionId
        ? {
            nullifiedExtras: [
              ...new Map(
                [...state.nullifiedExtras, ...history.nullifiedExtras].map((extra) => [extra.id, extra]),
              ).values(),
            ],
            shots: mergeShots(
              history.shots,
              revised?.size ? state.shots.filter((shot) => !revised.has(shot.id)) : state.shots,
            ),
          }
        : {},
    ),

  restore: ({ sessionId, discipline, mode, shots, nullifiedExtras, currentSeriesStartIndex }) =>
    set((state) => ({
      currentSessionId: sessionId,
      discipline,
      mode,
      shots: mergeShots(shots, state.currentSessionId === sessionId ? state.shots : []),
      nullifiedExtras,
      currentSeriesStartIndex,
    })),

  markPreparationShotNumberReset: () => {
    set((state) => {
      const resetIndex = state.shots.length;
      const lastResetIndex = state.preparationShotNumberResetIndices.at(-1);
      if (lastResetIndex === resetIndex) {
        return {};
      }

      return {
        preparationShotNumberResetIndices: [...state.preparationShotNumberResetIndices, resetIndex],
      };
    });
  },

  clearSessionData: () => {
    set({
      shots: [],
      nullifiedExtras: [],
      recordingError: null,
      targetResetError: null,
      nullificationMessage: null,
      currentSeriesStartIndex: 0,
      preparationShotNumberResetIndices: [],
    });
  },

  resetSession: () => {
    set({ ...initialState });
  },
}));
