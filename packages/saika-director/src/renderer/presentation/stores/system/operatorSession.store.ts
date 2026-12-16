import { create } from 'zustand';

import type { OperatorAccessStatus } from '@/shared/ipc/contracts';

interface OperatorSessionState {
  /** This window's operator access status, once read. The operator access panel writes it. */
  status: OperatorAccessStatus | null;
  /**
   * Increases when the window's operator changes after the first status was read: a sign-in or sign-out, an expired
   * session, or an account change that ended the session. A changed sign-in requirement or another account's change
   * leaves it.
   */
  actorGeneration: number;
  setStatus: (status: OperatorAccessStatus) => void;
}

/** The window's operator session as main reports it, for the screens that show operator-scoped data. */
export const useOperatorSessionStore = create<OperatorSessionState>((set) => ({
  status: null,
  actorGeneration: 0,
  setStatus: (status) =>
    set((state) => ({
      status,
      actorGeneration:
        state.status !== null && state.status.actor?.id !== status.actor?.id
          ? state.actorGeneration + 1
          : state.actorGeneration,
    })),
}));
