// SPDX-License-Identifier: MIT
import { useCallback, useEffect, useRef, useState } from 'react';

import { localProgressControls } from '@/renderer/presentation/policies/localProgressControls';
import {
  retryAthleteTargetControl,
  selectAthleteTargetMode,
} from '@/renderer/presentation/stores/athleteTargetControl';
import { isSameCompetitionPosition, useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { isProgressAllowed } from '@/renderer/presentation/stores/localProgressPermission';
import { switchSessionMode as switchMode } from '@/renderer/presentation/stores/sessionModeSwitch';
import { useSessionStore } from '@/renderer/presentation/stores/sessionStore';
import { competitionService } from '@/renderer/services/competitionService';
import { errorMessage } from '@/shared/errors/errorMessage';

export interface ModeSwitchActions {
  handlePreparationClick: () => Promise<void>;
  handleMatchClick: () => Promise<void>;
  handleNextStageClick: () => Promise<void>;
  /** Message of the last failed Preparation, Match or Next Stage command (null when none). */
  progressError: string | null;
  dismissProgressError: () => void;
}

interface PendingConfirmation {
  message: string;
  competitionId: string | null;
  sessionId: string | null;
  phase: ReturnType<typeof useCompetitionStore.getState>['phase'];
  membershipRevision: number | undefined;
  stageIndex: number;
  seriesIndex: number;
  athleteControlled: boolean;
  targetControlLoaded: boolean;
  action: () => Promise<void>;
}

function isCurrentConfirmation(pending: PendingConfirmation): boolean {
  const competition = useCompetitionStore.getState();
  return (
    isProgressAllowed() &&
    useDirectorMembershipStore.getState().membership?.revision === pending.membershipRevision &&
    isSameCompetitionPosition(competition, pending) &&
    Boolean(competition.athleteTargetControl) === pending.athleteControlled &&
    competition.athleteTargetControlLoaded === pending.targetControlLoaded &&
    useSessionStore.getState().currentSessionId === pending.sessionId
  );
}

/** A finished competition's session is finished too: its Preparation and Match are unavailable, as in the menu. */
function isFinishedCompetition({ competitionId, phase }: { competitionId: string | null; phase: string }): boolean {
  return competitionId !== null && phase === 'FINISHED';
}

const startStage = (competitionId: string) => competitionService.startStage({ competitionId });
const endStage = (competitionId: string) => competitionService.endStage({ competitionId });
const advanceStage = (competitionId: string) => competitionService.advanceStage({ competitionId });
const startNextSeries = (competitionId: string) => competitionService.startNextSeries({ competitionId });

export function useModeSwitchActions() {
  const markPreparationShotNumberReset = useSessionStore((s) => s.markPreparationShotNumberReset);
  const [confirmation, setConfirmation] = useState<PendingConfirmation | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);
  const pendingRef = useRef<PendingConfirmation | null>(null);

  const dismissProgressError = useCallback(() => setProgressError(null), []);
  const reportProgressError = useCallback((error: unknown) => {
    setProgressError(errorMessage(error));
  }, []);

  const cancelConfirmation = useCallback(() => {
    pendingRef.current = null;
    setConfirmation(null);
  }, []);

  const confirm = useCallback(async () => {
    const pending = pendingRef.current;
    cancelConfirmation();
    if (pending && isCurrentConfirmation(pending)) await pending.action();
  }, [cancelConfirmation]);

  const requestConfirmation = useCallback((message: string, action: () => Promise<void>) => {
    if (pendingRef.current || !isProgressAllowed()) return;
    const { competitionId, phase } = useCompetitionStore.getState();
    const pending = {
      message,
      membershipRevision: useDirectorMembershipStore.getState().membership?.revision,
      stageIndex: useCompetitionStore.getState().stageIndex,
      seriesIndex: useCompetitionStore.getState().seriesIndex,
      athleteControlled: Boolean(useCompetitionStore.getState().athleteTargetControl),
      targetControlLoaded: useCompetitionStore.getState().athleteTargetControlLoaded,
      competitionId,
      phase,
      sessionId: useSessionStore.getState().currentSessionId,
      action,
    };
    pendingRef.current = pending;
    setConfirmation(pending);
  }, []);

  useEffect(() => {
    const cancelIfChanged = () => {
      const pending = pendingRef.current;
      if (pending && !isCurrentConfirmation(pending)) cancelConfirmation();
    };
    const unsubscribeCompetition = useCompetitionStore.subscribe(cancelIfChanged);
    const unsubscribeSession = useSessionStore.subscribe(cancelIfChanged);
    const unsubscribeMembership = useDirectorMembershipStore.subscribe(cancelIfChanged);
    return () => {
      unsubscribeCompetition();
      unsubscribeSession();
      unsubscribeMembership();
    };
  }, [cancelConfirmation]);

  useEffect(() => {
    if (!confirmation) return;
    const timeout = window.setTimeout(cancelConfirmation, 5000);
    return () => window.clearTimeout(timeout);
  }, [confirmation, cancelConfirmation]);

  const prepare = useCallback(async () => {
    setProgressError(null);
    const { competitionId, phase } = useCompetitionStore.getState();
    try {
      if (competitionId && phase !== 'FINISHED') await startStage(competitionId);
      else await switchMode('SIGHTING');
      markPreparationShotNumberReset();
    } catch (error) {
      reportProgressError(error);
    }
  }, [markPreparationShotNumberReset, reportProgressError]);

  const match = useCallback(async () => {
    setProgressError(null);
    const { competitionId, phase } = useCompetitionStore.getState();
    if (competitionId && phase !== 'FINISHED') {
      try {
        if (phase === 'ACTIVE') {
          const scored = useCompetitionStore.getState().scored;
          if (!scored) {
            await endStage(competitionId);
            if (!isProgressAllowed()) return;
            await advanceStage(competitionId);
            if (!isProgressAllowed()) return;
            await startNextSeries(competitionId);
          }
        } else if (phase === 'SERIES_COMPLETE' || phase === 'SERIES_ENTERED' || phase === 'STAGE_ENTERED') {
          await startNextSeries(competitionId);
        }
      } catch (error) {
        reportProgressError(error);
      }
    } else {
      try {
        await switchMode('MATCH');
      } catch (error) {
        reportProgressError(error);
      }
    }
  }, [reportProgressError]);

  const handlePreparationClick = useCallback(async () => {
    const competition = useCompetitionStore.getState();
    if (pendingRef.current || isFinishedCompetition(competition)) return;
    if (!localProgressControls(useDirectorMembershipStore.getState(), 'sighting', competition).allowed) {
      await retryAthleteTargetControl();
      return;
    }
    if (competition.phase === 'ACTIVE' && competition.athleteTargetControl) {
      await selectAthleteTargetMode('SIGHTING');
      return;
    }
    const { competitionId, phase } = useCompetitionStore.getState();
    const { shots, currentSeriesStartIndex } = useSessionStore.getState();
    if (competitionId && phase !== 'FINISHED') {
      if (phase !== 'IDLE' && shots.length > 0) {
        requestConfirmation(
          phase === 'ACTIVE'
            ? 'End this session and wait to start again? The current session will be saved as finished.'
            : 'End this session and start the first stage again? The current session will be saved as finished.',
          prepare,
        );
        return;
      }
    } else if (phase !== 'FINISHED' && shots.length > currentSeriesStartIndex) {
      requestConfirmation('Start a new Preparation series?', prepare);
      return;
    }
    await prepare();
  }, [prepare, requestConfirmation]);

  const handleMatchClick = useCallback(async () => {
    const competition = useCompetitionStore.getState();
    if (pendingRef.current || isFinishedCompetition(competition)) return;
    if (!localProgressControls(useDirectorMembershipStore.getState(), 'match', competition).allowed) {
      await retryAthleteTargetControl();
      return;
    }
    if (competition.phase === 'ACTIVE' && competition.athleteTargetControl) {
      await selectAthleteTargetMode('MATCH');
      return;
    }
    const { competitionId, phase, scored } = useCompetitionStore.getState();
    const { shots, currentSeriesStartIndex } = useSessionStore.getState();
    if (competitionId && phase !== 'FINISHED') {
      if (phase === 'ACTIVE' && !scored && shots.length > currentSeriesStartIndex) {
        requestConfirmation('End preparation and start the match?', match);
        return;
      }
    } else if (phase !== 'FINISHED' && shots.length > currentSeriesStartIndex) {
      requestConfirmation('Start a new Match series?', match);
      return;
    }
    await match();
  }, [match, requestConfirmation]);

  const handleNextStageClick = useCallback(async () => {
    if (!isProgressAllowed()) return;
    const { competitionId, phase, scored } = useCompetitionStore.getState();
    if (!competitionId || phase === 'FINISHED') return;

    setProgressError(null);
    try {
      if (phase === 'ACTIVE' && !scored) {
        await endStage(competitionId);
      } else if (phase === 'SERIES_COMPLETE') {
        await advanceStage(competitionId);
      }
    } catch (error) {
      reportProgressError(error);
    }
  }, [reportProgressError]);

  return {
    handlePreparationClick,
    handleMatchClick,
    handleNextStageClick,
    progressError,
    dismissProgressError,
    confirmation,
    confirm,
    cancelConfirmation,
  };
}
