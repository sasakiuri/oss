// SPDX-License-Identifier: Apache-2.0
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type {
  ICompetitionTimer,
  SavedLaneClock,
  StoppedClockSample,
} from '@/main/modules/competition/domain/ICompetitionTimer';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption/domain/ICompetitionInterruptionControl';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { Mode } from '@/main/modules/session/domain/Mode';

interface RecoveryTimer extends Pick<ICompetitionTimer, 'stop'> {
  savedClock(state: CompetitionState | null): SavedLaneClock | null;
  restore(clock: SavedLaneClock): Promise<void>;
  stopOnClockChange(): StoppedClockSample | null;
}

interface RecoveryInterruptions extends Pick<ICompetitionInterruptionControl, 'get' | 'clear'> {
  holdAfterRestart(
    competition: CompetitionState,
    remainingSeconds: number,
    verified: boolean,
    clockContinuityLost?: boolean,
  ): Promise<void>;
  restoreTimedPause(competitionId: string): void;
}

export interface RestoreActiveRunDeps {
  competitions: ICompetitionRepository;
  sessions: ISessionRepository;
  membership: { readonly snapshot: { readonly competitionId: string | null } };
  timer: RecoveryTimer;
  interruptions: RecoveryInterruptions;
  safetyStopped: () => boolean;
  safetyCompetitionId: () => string | null;
  transferPending: () => boolean;
  createCompetition: () => Promise<unknown>;
  setAsideActiveRun: () => Promise<void>;
  restoreIndependentWorkflows: () => void;
  stopIndependentWorkflows: () => void;
  context: {
    bootstrap(
      sessions: ISessionRepository,
      competitions: ICompetitionRepository,
      interruptions: Pick<ICompetitionInterruptionControl, 'get'>,
    ): Promise<Mode | null>;
  };
}
