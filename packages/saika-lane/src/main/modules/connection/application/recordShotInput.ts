// SPDX-License-Identifier: Apache-2.0
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type { CompetitionShootOffWindow } from '@/main/modules/competition-shoot-off';
import type { RecordShotInput } from '@/main/modules/session';
import { ImpactPoint } from '@/main/modules/session/domain/ImpactPoint';
import type { ShotObservation } from '@/main/modules/shot-observation/domain/ShotObservation';
import type { TimedTargetShotDecision } from '@/main/modules/timed-target';

import { resolveShotProfiles, type ShotRecording } from './ShotRoutingPolicy';

interface RecordingContext {
  readonly sessionId: string;
  readonly competition: CompetitionState | null;
  readonly recording: Extract<ShotRecording, { nullify: false }>;
  readonly shootOff: CompetitionShootOffWindow | null;
  readonly timedTarget: TimedTargetShotDecision | null;
}

/** Build the session command from the original admission window, before recording can advance the competition. */
export function recordShotInput(
  observation: ShotObservation,
  { sessionId, competition, recording, shootOff, timedTarget }: RecordingContext,
): RecordShotInput {
  const profiles = resolveShotProfiles(competition, timedTarget);
  return {
    sessionId,
    impactPoint:
      observation.x !== null && observation.y !== null ? new ImpactPoint(observation.x, observation.y) : null,
    timestamp: observation.firedAt,
    receivedAt: observation.receivedAt,
    deviceScore: observation.deviceScoreX10 ?? undefined,
    reportedMode: observation.reportedMode ?? undefined,
    sourceObservationId: observation.id,
    ...(competition
      ? {
          competitionContext: {
            competitionId: competition.id,
            stageIndex: competition.currentStageIndex,
            seriesIndex: competition.currentSeriesIndex,
            ...(shootOff ? { shootOff: { runId: shootOff.runId, iteration: shootOff.iteration } } : {}),
            ...(recording.athleteModeObserved ? { athleteModeObserved: true as const } : {}),
          },
        }
      : {}),
    // A persisted stage is authoritative. Adapter context can be stale after a restart during MATCH.
    mode: recording.mode,
    ...profiles,
    ...(timedTarget?.executionContext ? { acquisitionContext: timedTarget.executionContext } : {}),
  };
}
