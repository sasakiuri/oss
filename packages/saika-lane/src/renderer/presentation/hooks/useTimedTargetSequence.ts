// SPDX-License-Identifier: Apache-2.0
import { useEffect, useRef, useState } from 'react';

import { latestOf, subscribeThenQuery } from '@/renderer/presentation/utils/subscribeThenQuery';
import { timedTargetService } from '@/renderer/services/timedTargetService';
import { errorMessage } from '@/shared/errors/errorMessage';
import type { TimedTargetStateDto } from '@/shared/ipc/contracts';

const ACTIVE_PHASES = new Set<TimedTargetStateDto['phase']>([
  'ARMED',
  'LOAD',
  'ATTENTION',
  'FIRING',
  'AFTER_TIME',
  'BETWEEN_EXPOSURES',
]);

/**
 * The running ISSF 25m timed-target sequence (null when none is active), the milliseconds to its next transition
 * and its local emergency cancellation. Reads the state on mount and follows its events. The sequence's target face
 * is the competition's: main starts every sequence on the face of the stage it runs in.
 */
export function useTimedTargetSequence() {
  const [display, setDisplay] = useState<{ sequence: TimedTargetStateDto; remaining: number | null } | null>(null);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const cancellation = useRef(0);
  useEffect(() => {
    let timer: number | undefined;
    let sequenceId: string | undefined;
    let offset = 0;
    const receive = (next: TimedTargetStateDto | null) => {
      window.clearTimeout(timer);
      if (!next || !ACTIVE_PHASES.has(next.phase)) {
        setDisplay(null);
        return;
      }
      // Keep the same time base across shot updates. Moving the wall clock
      // backwards must not prolong or reopen a signal that already expired.
      if (sequenceId !== next.sequenceId) {
        sequenceId = next.sequenceId;
        offset = Date.now() - performance.now();
      }
      const deadline = next.nextTransitionAt ? Date.parse(next.nextTransitionAt) : NaN;
      const tick = () => {
        const elapsed = performance.now();
        offset = Math.max(offset, Date.now() - elapsed);
        const remaining = Number.isFinite(deadline) ? Math.max(0, Math.ceil(deadline - (offset + elapsed))) : null;
        setDisplay({ sequence: next, remaining });
        // The last wake-up is at the edge, even between regular display ticks.
        if (remaining) timer = window.setTimeout(tick, Math.min(50, remaining));
      };
      tick();
    };
    const { onReply, onError } = latestOf(receive, () => undefined);
    const unsubscribe = subscribeThenQuery(
      window.electronAPI.on.timedTargetSequenceChanged,
      timedTargetService.getState,
      {
        onEvent: (next) => {
          cancellation.current++;
          receive(next);
          setCancelError(null);
        },
        onReply,
        onError,
      },
    );
    return () => {
      cancellation.current++;
      window.clearTimeout(timer);
      unsubscribe();
    };
  }, []);

  const sequence = display?.sequence ?? null;
  const remaining = display?.remaining ?? null;

  const cancel = (): void => {
    if (!sequence) return;
    const request = ++cancellation.current;
    setCancelError(null);
    void timedTargetService
      .cancel({ sequenceId: sequence.sequenceId, reason: 'Emergency local cancellation' })
      .catch((error: unknown) => {
        if (request === cancellation.current) setCancelError(errorMessage(error));
      });
  };

  return { sequence, remaining, cancel, cancelError };
}
