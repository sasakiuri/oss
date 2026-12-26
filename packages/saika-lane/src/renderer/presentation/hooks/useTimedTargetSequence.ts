// SPDX-License-Identifier: Apache-2.0
import { useEffect, useMemo, useState } from 'react';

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
  const [state, setState] = useState<TimedTargetStateDto | null>(null);
  const [now, setNow] = useState(Date.now());
  const [cancelError, setCancelError] = useState<string | null>(null);
  useEffect(() => {
    const receive = (next: TimedTargetStateDto | null) => {
      setState(next);
      setNow(Date.now());
    };
    const { onReply, onError } = latestOf(receive, () => undefined);
    return subscribeThenQuery(window.electronAPI.on.timedTargetSequenceChanged, timedTargetService.getState, {
      onEvent: (next) => {
        receive(next);
        setCancelError(null);
      },
      onReply,
      onError,
    });
  }, []);

  useEffect(() => {
    if (!state || !ACTIVE_PHASES.has(state.phase)) return;
    const timer = window.setInterval(() => setNow(Date.now()), 50);
    return () => window.clearInterval(timer);
  }, [state]);

  const remaining = useMemo(() => {
    if (!state?.nextTransitionAt) return null;
    return Math.max(0, Date.parse(state.nextTransitionAt) - now);
  }, [now, state]);

  const sequence = state && ACTIVE_PHASES.has(state.phase) ? state : null;

  const cancel = (): void => {
    if (!sequence) return;
    setCancelError(null);
    void timedTargetService
      .cancel({ sequenceId: sequence.sequenceId, reason: 'Emergency local cancellation' })
      .catch((error: unknown) => setCancelError(errorMessage(error)));
  };

  return { sequence, remaining, cancel, cancelError };
}
