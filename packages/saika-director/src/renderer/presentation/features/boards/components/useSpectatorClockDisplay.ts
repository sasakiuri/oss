// SPDX-License-Identifier: MIT
import { useEffect, useState } from 'react';
import { boardService } from '@/renderer/services';
import type { SpectatorClockReading } from '@/shared/ipc/contracts/board.contract';
import { projectSpectatorClock } from '../rangeClock';

export function useSpectatorClockDisplay(runId: string) {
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

  return projectSpectatorClock(reading, runId, now);
}
