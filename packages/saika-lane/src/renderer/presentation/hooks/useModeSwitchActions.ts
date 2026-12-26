// SPDX-License-Identifier: Apache-2.0
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  localProgressCommand,
  type ProgressAction,
  type ProgressStep,
} from '@/renderer/presentation/policies/localProgressControls';
import { retryAthleteTargetControl, selectAthleteTargetMode } from '@/renderer/presentation/stores/competitionSnapshot';
import { isSameCompetitionPosition, useCompetitionStore } from '@/renderer/presentation/stores/competitionStore';
import { useDirectorMembershipStore } from '@/renderer/presentation/stores/directorMembershipStore';
import { isProgressAllowed } from '@/renderer/presentation/stores/localProgressPermission';
import { switchSessionMode } from '@/renderer/presentation/stores/sessionModeSwitch';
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
    Boolean(competition.targetControl.value) === pending.athleteControlled &&
    (competition.targetControl.status === 'loaded') === pending.targetControlLoaded &&
    useSessionStore.getState().currentSessionId === pending.sessionId
  );
}

/** Sends one progress command to main. */
function runStep(step: ProgressStep): Promise<unknown> {
  if (step.command === 'switchMode') return switchSessionMode(step.mode);
  return competitionService[step.command]({ competitionId: step.competitionId });
}

export function useModeSwitchActions() {
  const markPreparationShotNumberReset = useSessionStore((s) => s.markPreparationShotNumberReset);
  const [confirmation, setConfirmation] = useState<PendingConfirmation | null>(null);
  const [progressError, setProgressError] = useState<string | null>(null);
  const pendingRef = useRef<PendingConfirmation | null>(null);

  const dismissProgressError = useCallback(() => setProgressError(null), []);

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
      athleteControlled: Boolean(useCompetitionStore.getState().targetControl.value),
      targetControlLoaded: useCompetitionStore.getState().targetControl.status === 'loaded',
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

  /** Sends the steps in order and reports the first failure; later steps need local progress to stay allowed. */
  const runSteps = useCallback(
    async (steps: readonly ProgressStep[], resetsPreparationNumbers: boolean) => {
      setProgressError(null);
      try {
        for (const [index, step] of steps.entries()) {
          if (index > 0) {
            if (!isProgressAllowed()) return;
            const current = useCompetitionStore.getState();
            if (
              step.command !== 'switchMode' &&
              (current.competitionId !== step.competitionId || current.phase === 'FINISHED')
            )
              return;
          }
          await runStep(step);
        }
        if (resetsPreparationNumbers) markPreparationShotNumberReset();
      } catch (error) {
        setProgressError(errorMessage(error));
      }
    },
    [markPreparationShotNumberReset],
  );

  /** Carries out what the button or key of `action` does now (see localProgressCommand). */
  const press = useCallback(
    async (action: ProgressAction) => {
      if (pendingRef.current) return;
      const { shots, currentSeriesStartIndex } = useSessionStore.getState();
      const command = localProgressCommand(
        action,
        useDirectorMembershipStore.getState(),
        useCompetitionStore.getState(),
        { shotCount: shots.length, currentSeriesStartIndex },
      );
      switch (command.kind) {
        case 'none':
          return;
        case 'retryTargetControl':
          await retryAthleteTargetControl();
          return;
        case 'selectTargetMode':
          await selectAthleteTargetMode(command.mode);
          return;
        case 'progress': {
          const run = () => runSteps(command.steps, command.resetsPreparationNumbers);
          if (command.confirmation) requestConfirmation(command.confirmation, run);
          else await run();
        }
      }
    },
    [runSteps, requestConfirmation],
  );

  const handlePreparationClick = useCallback(() => press('sighting'), [press]);
  const handleMatchClick = useCallback(() => press('match'), [press]);
  const handleNextStageClick = useCallback(() => press('nextStage'), [press]);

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
