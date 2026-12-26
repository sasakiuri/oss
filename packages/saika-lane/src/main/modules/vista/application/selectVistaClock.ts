// SPDX-License-Identifier: Apache-2.0
import type { VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';

import type { CompetitionClockSample } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { LaneInterruptionRecord } from '@/main/modules/competition-interruption/domain/LaneInterruptionRecord';
import type { CompetitionShootOffWindow } from '@/main/modules/competition-shoot-off';
import { isInterruptionStopped } from '@/shared/types/LaneInterruptionStatus';

interface ClockInput {
  shootOff: CompetitionShootOffWindow | null;
  previous: VistaSnapshot['clock'];
  finished: boolean;
  sampledClock: CompetitionClockSample | null;
  interruption: Pick<
    LaneInterruptionRecord,
    'status' | 'interruptionId' | 'capturedRemainingSeconds' | 'capturedAt'
  > | null;
  revision: number;
  label: string;
  bootId: string;
  now: number;
}

export function selectVistaClock({
  shootOff,
  previous,
  finished,
  sampledClock,
  interruption,
  revision,
  label,
  bootId,
  now,
}: ClockInput): VistaSnapshot['clock'] {
  if (shootOff) {
    if (shootOff.status === 'COMPLETE') return null;
    const start = Date.parse(shootOff.timerStartAt);
    const duration = shootOff.timerDurationSeconds * 1000;
    const end = start + duration;
    return {
      generation: `${shootOff.runId}:${shootOff.iteration}`,
      revision,
      label: 'Shoot-off',
      state: now < start ? 'stopped' : now >= end ? 'expired' : 'running',
      remainingMs: now >= end ? 0 : duration,
      sampledAt: now >= end ? end : start,
    };
  }
  // A competition may finish implicitly while its timer keeps running.
  if (sampledClock && !(finished && sampledClock.running)) {
    return {
      generation: `${bootId}:${sampledClock.generation}`,
      revision,
      label,
      state: sampledClock.remainingMs <= 0 ? 'expired' : sampledClock.running ? 'running' : 'stopped',
      remainingMs: sampledClock.remainingMs,
      sampledAt: sampledClock.sampledAt,
    };
  }
  if (isInterruptionStopped(interruption?.status)) {
    return {
      generation: interruption.interruptionId,
      revision,
      label,
      state: 'stopped',
      remainingMs: interruption.capturedRemainingSeconds * 1000,
      sampledAt: interruption.capturedAt.getTime(),
    };
  }
  return finished && previous?.state !== 'running' ? previous : null;
}
