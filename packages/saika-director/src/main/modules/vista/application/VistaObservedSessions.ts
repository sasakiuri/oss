// SPDX-License-Identifier: Apache-2.0
import type { ReportedLane, ScoredLane } from './VistaLaneStreams';
import type { Lane, SavedSource, VistaOperations } from './VistaSourceModel';

type LaneState = ReportedLane['competitionState'];

function isReadyBeforeFirstShot({ competitionState, score }: ReportedLane): boolean {
  return (
    competitionState.phase === 'READY' &&
    competitionState.currentSeries.shotsRecorded === 0 &&
    (!score || score.totalShotCount === 0)
  );
}

type SessionFields = Pick<SavedSource, 'sessionHistory' | 'observedSeriesCounts' | 'observedFromStart'>;

/** Tracks continuity and shot counts for one observation without modifying the preceding run. */
export class VistaObservedSessions {
  private readonly sessionHistory: SavedSource['sessionHistory'];
  private readonly observedSeriesCounts: SavedSource['observedSeriesCounts'];
  private readonly observedFromStart: Set<string>;

  constructor(
    previous: SavedSource | null,
    resetLanes: readonly ScoredLane[],
    private readonly transfers: Readonly<VistaOperations['completedTransfers']>,
  ) {
    this.sessionHistory = { ...previous?.sessionHistory };
    this.observedFromStart = new Set(previous?.observedFromStart ?? []);
    if (!resetLanes.length) {
      this.observedSeriesCounts = { ...previous?.observedSeriesCounts };
      return;
    }

    // Scan the saved series once. Session IDs can contain a colon, so match whole prefixes.
    const prefixes = new Set<string>();
    const lengths = new Set<number>();
    for (const lane of resetLanes) {
      const session = lane.competitionState.sessionId;
      this.sessionHistory[session] = [session];
      const prefix = `${session}:`;
      prefixes.add(prefix);
      lengths.add(prefix.length);
    }
    const counts = previous?.observedSeriesCounts ?? {};
    const retained = Object.keys(counts).filter((key) => {
      for (const length of lengths) if (prefixes.has(key.slice(0, length))) return false;
      return true;
    });
    this.observedSeriesCounts = Object.fromEntries(retained.map((key) => [key, counts[key]!]));
  }

  /** Remember a reported session even when it cannot yet replace the Lane's saved session. */
  record(prior: Lane | undefined, next: ReportedLane, reset: boolean): boolean {
    const state = next.competitionState;
    const previous = prior?.competitionState;
    this.sessionHistory[state.sessionId] ??= [state.sessionId];
    if (previous && previous.sessionId !== state.sessionId && !this.transferred(next)) {
      const forwardStage =
        !previous.currentStage.scored &&
        state.currentStage.scored &&
        state.currentStage.index > previous.currentStage.index &&
        prior?.assignment?.athlete?.id === next.assignment?.athlete?.id;
      if (forwardStage) this.continueStage(previous, state);
      else if (!reset) return false;
    }
    const key = `${state.sessionId}:${state.currentStage.index}:${state.currentSeries.index}`;
    this.observedSeriesCounts[key] = Math.max(this.observedSeriesCounts[key] ?? 0, state.currentSeries.shotsRecorded);
    if (isReadyBeforeFirstShot(next)) this.observedFromStart.add(state.sessionId);
    return true;
  }

  fields(): SessionFields {
    return {
      sessionHistory: this.sessionHistory,
      observedSeriesCounts: this.observedSeriesCounts,
      observedFromStart: [...this.observedFromStart],
    };
  }

  private transferred(next: ReportedLane): boolean {
    // Retirement can clear the live source assignment before the target reports. Use the acknowledged bundle.
    return this.transfers.some(
      (transfer) =>
        transfer.destinationLaneId === next.laneId &&
        transfer.sessionId === next.competitionState.sessionId &&
        transfer.athleteId === next.assignment?.athlete?.id,
    );
  }

  private continueStage(previous: LaneState, state: LaneState): void {
    this.sessionHistory[state.sessionId] = [
      ...(this.sessionHistory[previous.sessionId] ?? [previous.sessionId]),
      state.sessionId,
    ];
    if (
      this.observedFromStart.has(previous.sessionId) &&
      ['SIGHTING_COMPLETE', 'STAGE_COMPLETE', 'SERIES_COMPLETE'].includes(previous.phase)
    )
      this.observedFromStart.add(state.sessionId);
  }
}
