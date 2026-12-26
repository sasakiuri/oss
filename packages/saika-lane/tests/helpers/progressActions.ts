// SPDX-License-Identifier: Apache-2.0
import { expect, vi } from 'vitest';

import { competitionService } from '@/renderer/services/competitionService';
import { sessionService } from '@/renderer/services/sessionService';

export function spyOnProgress(sessionId: string) {
  return {
    switchMode: vi.spyOn(sessionService, 'switchMode').mockResolvedValue(undefined),
    startStage: vi.spyOn(competitionService, 'startStage').mockResolvedValue({ sessionId }),
    endStage: vi.spyOn(competitionService, 'endStage').mockResolvedValue(undefined),
    advanceStage: vi.spyOn(competitionService, 'advanceStage').mockResolvedValue(undefined),
    startNextSeries: vi.spyOn(competitionService, 'startNextSeries').mockResolvedValue(undefined),
  };
}

/** Athlete target selection is separate from local progress and session mode. */
export function expectNoLocalProgress() {
  expect(competitionService.startStage).not.toHaveBeenCalled();
  expect(competitionService.endStage).not.toHaveBeenCalled();
  expect(competitionService.advanceStage).not.toHaveBeenCalled();
  expect(competitionService.startNextSeries).not.toHaveBeenCalled();
  expect(sessionService.switchMode).not.toHaveBeenCalled();
}
