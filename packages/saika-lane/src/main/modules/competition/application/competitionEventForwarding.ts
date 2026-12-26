// SPDX-License-Identifier: Apache-2.0
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

/** The competition state the renderer shows and its clock, which runs apart from it. */
export const competitionEventForwarding: readonly EventForwardingRule[] = [
  {
    eventType: 'CompetitionStateChanged',
    event: 'competitionStateChanged',
    extractPayload: (event) => event.state,
  },
  {
    eventType: 'CompetitionStateUnavailable',
    event: 'competitionStateUnavailable',
    extractPayload: ({ competitionId, activeSessionId }) => ({ competitionId, activeSessionId }),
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
];
