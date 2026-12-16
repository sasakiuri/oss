import { create } from 'zustand';

import type { OperatorAccessStatus } from '@/shared/ipc/contracts';

interface OperatorSessionState {
  /** This window's operator access status, once read. The operator access panel writes it. */
  status: OperatorAccessStatus | null;
  setStatus: (status: OperatorAccessStatus) => void;
}

/** The window's operator session as main reports it, for the screens that show operator-scoped data. */
export const useOperatorSessionStore = create<OperatorSessionState>((set) => ({
  status: null,
  setStatus: (status) => set({ status }),
}));
