// SPDX-License-Identifier: Apache-2.0
import type { CompetitionStateDto } from '@/shared/ipc/contracts';
import { CompetitionStateDtoSchema } from '@/shared/ipc/contracts/competition.contract';

/** An active match stage in the main process's competition snapshot format. */
export function rendererCompetition(overrides: Partial<CompetitionStateDto> = {}): CompetitionStateDto {
  return CompetitionStateDtoSchema.parse({
    id: 'comp-1',
    sessionId: 'session-1',
    phase: 'ACTIVE',
    currentStageIndex: 1,
    currentSeriesIndex: 0,
    seriesShotCount: 0,
    timer: { remainingSeconds: 600, totalSeconds: 1000, formattedRemaining: '10:00', isExpired: false },
    currentStageName: 'Match',
    scored: true,
    shotsPerSeries: 10,
    acc: 'DECIMAL',
    interruption: null,
    athleteTargetControl: null,
    effectiveMode: 'MATCH',
    ...overrides,
  });
}
