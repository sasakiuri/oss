import { useCallback, useRef, useState } from 'react';

import { errorMessage } from '@/renderer/services/serviceError';

export interface AsyncActionOptions {
  /** Runs one action at a time: `run` ignores a call while another action runs and resolves false. */
  readonly exclusive?: boolean;
  /** The error text of a thrown value that is not an `Error`, unless `run` is given its own. */
  readonly failure?: string;
}

export interface AsyncAction {
  readonly busy: boolean;
  readonly error: string | null;
  readonly setError: (error: string | null) => void;
  /**
   * Clears the error, marks the action busy and runs `work`. A thrown value becomes the error message
   * (`errorMessage(caught, fallback)`). Resolves `true` when `work` completed.
   */
  readonly run: (work: () => Promise<void>, fallback?: string) => Promise<boolean>;
}

/** Busy and error state for a panel's commands; with `exclusive`, the commands run one at a time. */
export function useAsyncAction({ exclusive = false, failure }: AsyncActionOptions = {}): AsyncAction {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const activeCount = useRef(0);

  const run = useCallback(
    async (work: () => Promise<void>, fallback = failure): Promise<boolean> => {
      if (exclusive && activeCount.current > 0) return false;
      activeCount.current += 1;
      setBusy(true);
      setError(null);
      try {
        await work();
        return true;
      } catch (caught) {
        setError(errorMessage(caught, fallback));
        return false;
      } finally {
        activeCount.current -= 1;
        if (activeCount.current === 0) setBusy(false);
      }
    },
    [exclusive, failure],
  );

  return { busy, error, setError, run };
}
