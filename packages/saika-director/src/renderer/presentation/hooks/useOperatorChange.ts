import { useEffect, useRef } from 'react';

import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';

/** The number of operator changes of this window so far (see the operator session store), for a key. */
export function useOperatorGeneration(): number {
  return useOperatorSessionStore((state) => state.actorGeneration);
}

/** Calls `onChange` when the window's operator changes while the caller is mounted (see the operator session store). */
export function useOperatorChange(onChange: () => void): void {
  const generation = useOperatorGeneration();
  const seen = useRef(generation);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (seen.current === generation) return;
    seen.current = generation;
    latest.current();
  }, [generation]);
}
