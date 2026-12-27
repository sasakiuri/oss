// SPDX-License-Identifier: Apache-2.0
import type { VistaParticipant, VistaSnapshot } from '@sasakiuri/saika-protocol/Vista';
import type { Lane, SavedSource } from './VistaSourceModel';

type ClockSource = Pick<SavedSource, 'competition' | 'upstreamConnected'>;

/** Unconfirmed active Lanes, individual interruptions and safety stops prevent a shared clock. */
export function projectRangeClock(source: SavedSource, now: number): VistaSnapshot['clock'] {
  // The retired Lane stays in history with the STOP required for the transfer.
  const retired = new Set(source.competition.transferredSourceLaneIds);
  if (
    !source.competition.finishedAt &&
    source.competition.laneIds.some((laneId) => !retired.has(laneId) && !source.confirmedLaneIds?.includes(laneId))
  )
    return null;
  if (
    source.lanes.some(
      (lane) =>
        !retired.has(lane.laneId) && (lane.competitionState?.interruption || lane.safetyState?.status === 'STOPPED'),
    )
  )
    return null;
  return competitionClock(source, now);
}

/** Wall time selects scheduled vs running. Only published evidence advances the sample sent to Vista. */
function competitionClock({ competition, upstreamConnected }: ClockSource, now: number): VistaSnapshot['clock'] {
  const timer = competition.activeTimer;
  if ((!upstreamConnected && !competition.finishedAt) || !timer) return null;
  const startsAt = Date.parse(timer.timerStartAt);
  const publishedAt = Date.parse(competition.publishedAt);
  const scheduled = !competition.finishedAt && now < startsAt;
  const sampledAt = scheduled ? publishedAt : Math.max(publishedAt, startsAt);
  const effectiveAt = competition.finishedAt ? Date.parse(competition.finishedAt) : sampledAt;
  const durationMs = timer.timerDurationSeconds * 1000;
  return {
    generation: `${competition.competitionId}:${timer.timerStartAt}:${timer.stageIndex}:${timer.seriesIndex}`,
    revision: Math.max(0, sampledAt),
    label: scheduled ? 'Scheduled' : timer.timerScope === 'STAGE' ? 'Stage' : 'Series',
    state: competition.finishedAt || scheduled ? 'stopped' : 'running',
    remainingMs: scheduled ? durationMs : Math.max(0, startsAt + durationMs - effectiveAt),
    sampledAt,
  };
}

/** A safety stop takes precedence over a Lane interruption, which in turn overrides the shared timer. */
export function projectLaneClock(
  source: ClockSource,
  state: NonNullable<Lane['competitionState']>,
  safety: Lane['safetyState'],
  time: { readonly now: () => number },
): VistaParticipant['clock'] {
  const now = time.now();
  const publishedAt = Date.parse(state.publishedAt);
  if (safety?.status === 'STOPPED') {
    if (safety.timerSnapshot?.competitionId !== source.competition.competitionId) return null;
    return {
      generation: `${state.sessionId}:${safety.safetyStopId}`,
      revision: Math.max(0, Date.parse(safety.publishedAt)),
      label: 'Stopped',
      state: 'stopped',
      remainingMs: safety.timerSnapshot.remainingSeconds * 1000,
      sampledAt: publishedAt,
    };
  }

  const finished = Boolean(source.competition.finishedAt) || state.phase === 'FINISHED';
  const interruption = state.interruption;
  if (!interruption) {
    const clock = competitionClock(source, time.now());
    return finished && clock?.state === 'running' ? null : clock;
  }

  const startsAt =
    (interruption.status === 'RUNNING_MATCH' || interruption.status === 'SIGHTING') && interruption.resumeAt !== null
      ? Date.parse(interruption.resumeAt)
      : null;
  // Finish does not capture the interruption timer's actual stopped sample.
  if (finished && startsAt !== null) return null;
  const scheduled = startsAt !== null && now < startsAt;
  const running = startsAt !== null && !scheduled;
  const sampledAt = running ? Math.max(publishedAt, startsAt) : publishedAt;
  const elapsedMs = running ? sampledAt - startsAt : 0;
  const allottedSeconds = interruption.authorizedRemainingSeconds ?? interruption.capturedRemainingSeconds;
  return {
    generation: `${state.sessionId}:${interruption.interruptionId}`,
    revision: Math.max(0, sampledAt),
    label: scheduled ? 'Scheduled' : interruption.status,
    state: running ? 'running' : 'stopped',
    remainingMs:
      startsAt === null
        ? interruption.capturedRemainingSeconds * 1000
        : Math.max(0, allottedSeconds * 1000 - elapsedMs),
    sampledAt,
  };
}
