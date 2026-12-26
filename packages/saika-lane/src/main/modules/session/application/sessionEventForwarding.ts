// SPDX-License-Identifier: Apache-2.0
import type { EventForwardingRule } from '@/main/shared-infra/ipc/EventForwardingRule';

import { toShotDto } from './toShotDto';

/** Session changes and shot recording results the renderer shows. */
export const sessionEventForwarding: readonly EventForwardingRule[] = [
  {
    eventType: 'ShotRecordingFailed',
    event: 'error',
    extractPayload: (event) => ({
      code: 'SHOT_PROGRESS_FAILED',
      message: event.message,
      userMessage: event.message,
      severity: 'error',
    }),
  },
  {
    eventType: 'ShotRecorded',
    event: 'shotRecorded',
    extractPayload: (event) => ({
      sessionId: event.aggregateId,
      shot: toShotDto(event.shot, event.reportedMode ?? null),
    }),
  },
  {
    eventType: 'SessionStarted',
    event: 'sessionStarted',
    extractPayload: (event) => ({
      sessionId: event.aggregateId,
      discipline: event.discipline.value,
    }),
  },
  {
    eventType: 'ModeSwitched',
    event: 'modeSwitched',
    extractPayload: (event) => ({
      sessionId: event.aggregateId,
      mode: event.newMode.value,
    }),
  },
  {
    eventType: 'ShotHistoryRevised',
    event: 'shotHistoryRevised',
    extractPayload: (event) => ({ sessionId: event.aggregateId, shotIds: [...event.shotIds] }),
  },
  {
    eventType: 'SessionReset',
    event: 'sessionReset',
    extractPayload: (event) => ({
      sessionId: event.aggregateId,
    }),
  },
];
