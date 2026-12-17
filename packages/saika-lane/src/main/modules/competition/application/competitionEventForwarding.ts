// SPDX-License-Identifier: MIT
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

/** Competition progress, timer and interruption changes the renderer shows. */
export const competitionEventForwarding: readonly EventForwardingRule[] = [
  {
    eventType: 'CompetitionStateChanged',
    event: 'competitionStateChanged',
    extractPayload: (event) => event.state,
  },
  {
    eventType: 'CompetitionStarted',
    event: 'competitionStarted',
    extractPayload: (event) => ({
      competitionId: event.aggregateId,
      competitionTypeId: event.competitionTypeId,
      sessionId: event.sessionId,
      config: event.config,
      shotsPerSeries: event.config.shotsPerSeries,
      acc: event.config.acc,
      targetProfileId: event.targetProfileId,
      scoringGaugeProfileId: event.scoringGaugeProfileId,
    }),
  },
  {
    eventType: 'PhaseChanged',
    event: 'phaseChanged',
    extractPayload: (event) => ({
      previousPhase: event.previousPhase,
      newPhase: event.newPhase,
      stageIndex: event.stageIndex,
      seriesIndex: event.seriesIndex,
      stageName: event.stageName,
      scored: event.scored,
      targetProfileId: event.targetProfileId,
      scoringGaugeProfileId: event.scoringGaugeProfileId,
    }),
  },
  {
    eventType: 'CompetitionProgressChanged',
    event: 'competitionProgressChanged',
    extractPayload: (event) => ({
      competitionId: event.aggregateId,
      stageIndex: event.stageIndex,
      seriesIndex: event.seriesIndex,
      shotCount: event.shotCount,
    }),
  },
  {
    eventType: 'TimerTick',
    event: 'timerTick',
    extractPayload: (event) => ({
      remainingSeconds: event.remainingSeconds,
      totalSeconds: event.totalSeconds,
      formattedRemaining: event.formattedRemaining,
    }),
  },
  {
    eventType: 'TimerExpired',
    event: 'timerExpired',
    extractPayload: (event) => ({
      stageIndex: event.stageIndex,
    }),
  },
  {
    eventType: 'CompetitionInterruptionChanged',
    event: 'competitionInterruptionChanged',
    extractPayload: (event) => ({
      competitionId: event.aggregateId,
      interruptionId: event.interruptionId,
      status: event.status,
      remainingSeconds: event.remainingSeconds,
      unlimitedSightingShots: event.unlimitedSightingShots,
      remainingTimeVerified: event.remainingTimeVerified,
    }),
  },
  {
    eventType: 'SeriesCompleted',
    event: 'seriesCompleted',
    extractPayload: (event) => ({
      stageIndex: event.stageIndex,
      seriesIndex: event.seriesIndex,
      shotCount: event.shotCount,
    }),
  },
  {
    eventType: 'CompetitionFinished',
    event: 'competitionFinished',
    extractPayload: (event) => ({
      sessionId: event.sessionId,
    }),
  },
];
