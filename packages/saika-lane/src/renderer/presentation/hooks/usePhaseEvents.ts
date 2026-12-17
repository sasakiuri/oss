// SPDX-License-Identifier: MIT
import { useEffect } from 'react';

import { knownScoringGaugeProfileId, knownTargetProfileId } from '@/shared/target';

import { useCompetitionStore } from '../stores/competitionStore';
import { useSessionStore } from '../stores/sessionStore';

/** Applies stage, series and timer updates together from phaseChanged. */
export function usePhaseEvents(): void {
  const applyPhaseChange = useCompetitionStore((s) => s.applyPhaseChange);
  const resetCompetition = useCompetitionStore((s) => s.resetCompetition);
  const setCompetitionId = useCompetitionStore((s) => s.setCompetitionId);
  const setShotsPerSeries = useCompetitionStore((s) => s.setShotsPerSeries);
  const setAcc = useCompetitionStore((s) => s.setAcc);
  const setInterruption = useCompetitionStore((s) => s.setInterruption);

  useEffect(() => {
    const unsubPhaseChanged = window.electronAPI.on.phaseChanged((data) => {
      const previous = useCompetitionStore.getState();
      if (
        !data.scored &&
        (data.stageIndex !== previous.stageIndex ||
          previous.scored ||
          (previous.phase === 'IDLE' && data.newPhase === 'ACTIVE'))
      ) {
        const session = useSessionStore.getState();
        session.setCurrentSeriesStartIndex(session.shots.length);
      }
      applyPhaseChange(
        data.newPhase,
        data.stageIndex,
        data.seriesIndex,
        data.scored,
        knownTargetProfileId(data.targetProfileId),
        knownScoringGaugeProfileId(data.scoringGaugeProfileId),
      );
    });
    return () => unsubPhaseChanged();
  }, [applyPhaseChange]);

  useEffect(() => {
    // Main is SERIES_COMPLETE at the completed series, also when a shot completed it without a phase change.
    const unsubSeriesCompleted = window.electronAPI.on.seriesCompleted((data) => {
      const { scored, targetProfileId, scoringGaugeProfileId } = useCompetitionStore.getState();
      applyPhaseChange(
        'SERIES_COMPLETE',
        data.stageIndex,
        data.seriesIndex,
        scored,
        targetProfileId,
        scoringGaugeProfileId,
      );
      setInterruption(null);
    });
    return () => unsubSeriesCompleted();
  }, [applyPhaseChange, setInterruption]);

  useEffect(() => {
    const unsubCompetitionStarted = window.electronAPI.on.competitionStarted((data) => {
      resetCompetition();
      setCompetitionId(data.competitionId);
      if (typeof data.shotsPerSeries === 'number') {
        setShotsPerSeries(data.shotsPerSeries);
      }
      setAcc(data.acc);
      // Shots before Preparation are scored on the first stage's face, so draw that face.
      applyPhaseChange(
        'IDLE',
        0,
        0,
        false,
        knownTargetProfileId(data.targetProfileId),
        knownScoringGaugeProfileId(data.scoringGaugeProfileId),
      );
    });
    return () => unsubCompetitionStarted();
  }, [resetCompetition, setCompetitionId, setShotsPerSeries, setAcc, applyPhaseChange]);

  useEffect(() => {
    const unsubCompetitionFinished = window.electronAPI.on.competitionFinished(() => {
      applyPhaseChange('FINISHED', 0, 0, false);
    });
    return () => unsubCompetitionFinished();
  }, [applyPhaseChange]);
}
