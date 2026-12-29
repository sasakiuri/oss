// SPDX-License-Identifier: Apache-2.0
import { onTestFinished, vi } from 'vitest';

import { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import { AR60 } from '@/main/modules/competition/domain/competitionTypes';
import { CompetitionRepositoryImpl } from '@/main/modules/competition/infra/CompetitionRepositoryImpl';
import { LaneTimerService } from '@/main/modules/competition/infra/LaneTimerService';
import { CompetitionInterruptionService } from '@/main/modules/competition-interruption/application/CompetitionInterruptionService';
import { LocalCompetitionInterruptionRepository } from '@/main/modules/competition-interruption/infra/LocalCompetitionInterruptionRepository';
import { SessionContextCache } from '@/main/modules/connection/infra/SessionContextCache';
import { DirectorMembership } from '@/main/modules/lane-assignment';
import { laneClockEpoch } from '@/main/shared-infra/clockEpoch';
import { ActiveRunStartup } from '@/main/startup/restoreActiveRun';

import { buildSession } from './factories';
import {
  createMockCommandBus,
  createMockEventBus,
  createMockSessionRepository,
  createMockStorage,
} from './mockDependencies';

export async function activeRunFixture(joined = false, type = AR60) {
  vi.useFakeTimers();
  onTestFinished(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
  });
  const storage = createMockStorage();
  const events = createMockEventBus();
  const competitions = new CompetitionRepositoryImpl(storage);
  const sessions = createMockSessionRepository();
  const session = buildSession();
  vi.mocked(sessions.findById).mockResolvedValue(session);
  const membership = new DirectorMembership(storage, events);
  const timer = new LaneTimerService(competitions, events, storage);
  const interruptions = new CompetitionInterruptionService(
    new LocalCompetitionInterruptionRepository(storage),
    competitions,
    timer,
    createMockCommandBus(),
    events,
    sessions,
  );
  const active = CompetitionState.create('run', session.id, type.config)
    .startStage()
    .endStage()
    .advanceToNextStage()
    .startNextSeries();
  await competitions.save(active);
  if (joined) membership.setCompetitionId(active.id);
  const createCompetition = vi.fn(async () => {
    await competitions.save(CompetitionState.create('new', session.id, type.config));
  });
  const deps = {
    setAsideActiveRun: () => competitions.clearActivePointer(),
    competitions,
    sessions,
    membership,
    timer,
    interruptions,
    createCompetition,
    safetyStopped: () => false,
    safetyCompetitionId: (): string | null => null,
    transferPending: () => false,
    restoreIndependentWorkflows: vi.fn(),
    stopIndependentWorkflows: vi.fn(),
    context: new SessionContextCache(events),
  };
  return { ...deps, deps, storage, session, active, startup: new ActiveRunStartup(deps) };
}

export function saveClock(
  { active, storage }: Awaited<ReturnType<typeof activeRunFixture>>,
  offsetMs: number,
  clockEpoch: string = laneClockEpoch,
) {
  const clock = {
    competitionId: active.id,
    clockEpoch,
    expiresAtMs: Date.now() + offsetMs,
    totalSeconds: active.timer.totalSeconds,
    stageTimerIndex: active.currentStageIndex,
  };
  storage.set('competitionClock', clock);
  return clock;
}
