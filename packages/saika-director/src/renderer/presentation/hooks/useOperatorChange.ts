import { useEffect, useRef } from 'react';

import { useOperatorSessionStore } from '@/renderer/presentation/stores/system/operatorSession.store';

/** Calls `onChange` when the window's operator changes while the caller is mounted (see the operator session store). */
export function useOperatorChange(onChange: () => void): void {
  const generation = useOperatorSessionStore((state) => state.actorGeneration);
  const seen = useRef(generation);
  const latest = useRef(onChange);
  latest.current = onChange;
  useEffect(() => {
    if (seen.current === generation) return;
    seen.current = generation;
    latest.current();
  }, [generation]);
}
