// SPDX-License-Identifier: MIT
import { useCallback, useRef, useState } from 'react';

import { errorMessage } from '@/renderer/services/serviceError';

/**
 * Busy and error state of a desk section whose requests run one at a time: a request started while another runs is
 * ignored. A failure shows its message, or `failure` when the thrown value is not an `Error`.
 */
export function useSingleFlight(failure: string) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useRef(false);
  const run = useCallback(
    async (action: () => Promise<void>) => {
      if (lock.current) return;
      lock.current = true;
      setBusy(true);
      setError(null);
      try {
        await action();
      } catch (caught) {
        setError(errorMessage(caught, failure));
      } finally {
        lock.current = false;
        setBusy(false);
      }
    },
    [failure],
  );
  return { busy, error, setError, run };
}
