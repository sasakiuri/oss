// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { boardService } from '@/renderer/services';
import type { SpectatorClockReading } from '@/shared/ipc/contracts/board.contract';
import { RangeClockDisplay } from './RangeClockDisplay';
import type { RangeClockStatus } from '../rangeClock';

export function SpectatorClockDisplay({ runId }: { runId: string }) {
  const [reading, setReading] = useState<SpectatorClockReading | null>(null);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let next: SpectatorClockReading | null = null;
      try {
        const answer = await boardService.getSpectatorClock();
        if (answer.success && answer.data.runId === runId) next = answer.data;
      } catch {
        // A closed or unavailable source is shown as unavailable on this board.
        next = null;
      }
      if (!disposed) {
        setReading(next);
        setNow(Date.now());
        timer = setTimeout(() => void poll(), 500);
      }
    }
    void poll();
    return () => {
      disposed = true;
      clearTimeout(timer);
    };
  }, [runId]);

  const clock = reading?.runId === runId ? reading : null;
  let status: RangeClockStatus = 'UNAVAILABLE';
  let remaining: number | null = null;
  if (clock) {
    if (clock.finishedAt) status = 'FINISHED';
    else if (!clock.startedAt) status = 'IDLE';
    else {
      const elapsed = Math.max(0, now - Date.parse(clock.startedAt));
      remaining = Math.max(0, Math.ceil(clock.durationSeconds - elapsed / 1000));
      status = remaining === 0 ? 'AWAITING_CONFIRMATION' : 'RUNNING';
    }
  }
  return (
    <RangeClockDisplay
      compact
      clock={{
        source: 'NODE_SPECTATOR_CLOCK',
        ruleReference: null,
        status,
        competitionId: runId,
        competitionName: null,
        phase: null,
        remainingSeconds: remaining,
        startsInSeconds: null,
        timerScope: null,
        synchronized: clock !== null,
        observedAtMs: now,
      }}
    />
  );
}
