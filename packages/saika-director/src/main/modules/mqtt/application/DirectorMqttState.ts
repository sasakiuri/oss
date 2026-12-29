// SPDX-License-Identifier: Apache-2.0
import { compareUtcInstants } from '@/main/domain/compareUtcInstants';
import type { CompetitionStatePayload } from '@sasakiuri/saika-protocol/CompetitionState';
import type { CompetitionShotPayload } from '@sasakiuri/saika-protocol/Shots';
import {
  EMPTY_COMPETITION_LANE_DATA,
  type CompetitionLaneData,
  type CompetitionLaneSnapshotRevision,
  type CompetitionResultLane,
  type DirectorLaneSnapshot,
} from './DirectorMqttTypes';

function newestFirst(a: CompetitionStatePayload, b: CompetitionStatePayload): number {
  return compareUtcInstants(b.publishedAt, a.publishedAt) || a.competitionId.localeCompare(b.competitionId);
}

type LaneShotHistory = Map<string, CompetitionShotPayload>;

const SIGNAL_FIELDS = ['rangeOfficerRequest', 'estComplaintSignal', 'qualificationMalfunctionSignal'] as const;
type SignalField = (typeof SIGNAL_FIELDS)[number];

function signalId(signal: DirectorLaneSnapshot[SignalField]): string | null {
  if (!signal) return null;
  return 'requestId' in signal ? signal.requestId : signal.signalId;
}

/** Broker-scoped read model. Retained delivery order does not determine Lane ownership. */
export class DirectorMqttState {
  private readonly lanes = new Map<string, DirectorLaneSnapshot>();
  private readonly competitions = new Map<string, CompetitionStatePayload>();
  private readonly competitionLaneData = new Map<string, Map<string, CompetitionLaneData>>();
  private readonly competitionLaneSnapshotRevisions = new Map<string, Map<string, CompetitionLaneSnapshotRevision>>();
  private readonly competitionShots = new Map<string, Map<string, LaneShotHistory>>();
  private readonly seenShotIds = new Set<string>();
  private readonly supersededSignals = new Set<string>();
  private seenShotQueue: string[] = [];
  private nextCompetitionLaneSnapshotRevision = 0;
  private readonly competitionLaneSnapshotListeners = new Set<() => void>();
  private readonly pendingSnapshotWaits = new Set<() => void>();

  constructor(
    private readonly commandTimeoutMs: number,
    private readonly onStateChanged: () => void,
  ) {}

  getLane(laneId: string): DirectorLaneSnapshot | undefined {
    return this.lanes.get(laneId);
  }
  getLanes(): DirectorLaneSnapshot[] {
    return [...this.lanes.values()];
  }
  getCompetition(competitionId: string): CompetitionStatePayload | undefined {
    return this.competitions.get(competitionId);
  }
  getCompetitions(): CompetitionStatePayload[] {
    return [...this.competitions.values()].sort(newestFirst);
  }
  setCompetition(state: CompetitionStatePayload): void {
    this.competitions.set(state.competitionId, state);
  }

  removeCompetition(competitionId: string): void {
    this.competitions.delete(competitionId);
    this.competitionLaneData.delete(competitionId);
    this.competitionLaneSnapshotRevisions.delete(competitionId);
    this.competitionShots.delete(competitionId);
  }

  reset(): void {
    this.lanes.clear();
    this.competitions.clear();
    this.competitionLaneData.clear();
    this.competitionLaneSnapshotRevisions.clear();
    this.competitionShots.clear();
    this.seenShotIds.clear();
    this.supersededSignals.clear();
    this.seenShotQueue = [];
    this.nextCompetitionLaneSnapshotRevision = 0;
    this.cancelPendingSnapshotWaits();
  }

  cancelPendingSnapshotWaits(): void {
    for (const cancel of [...this.pendingSnapshotWaits]) cancel();
  }

  updateLane(laneId: string, patch: Partial<Omit<DirectorLaneSnapshot, 'laneId'>>): void {
    const current = this.getOrCreateLane(laneId);
    // Each retained signal arrives on its own topic. Ignore its replay, including the old lastSeenAt.
    for (const field of SIGNAL_FIELDS) {
      const incoming = patch[field];
      if (incoming && !this.acceptSignal(current, field, incoming)) return;
    }
    this.lanes.set(laneId, { ...current, ...patch });
    this.onStateChanged();
  }

  private acceptSignal(
    current: DirectorLaneSnapshot,
    field: SignalField,
    incoming: NonNullable<DirectorLaneSnapshot[SignalField]>,
  ): boolean {
    const previous = current[field];
    const previousId = signalId(previous);
    const id = signalId(incoming);
    if (id && id === previousId) return previous?.status !== 'CLEARED' || incoming.status !== 'ACTIVE';

    // Wall clocks can move back. A new identity replaces the previous one even with an earlier timestamp.
    const prefix = `${current.laneId}:${field}:`;
    if (id && this.supersededSignals.has(prefix + id)) return false;
    // An empty retained state carries no ruling about an active identity during a restart.
    if (previousId && (id || previous?.status === 'CLEARED')) {
      this.supersededSignals.add(prefix + previousId);
      if (this.supersededSignals.size > 10_000)
        this.supersededSignals.delete(this.supersededSignals.values().next().value!);
    }
    return true;
  }

  private getOrCreateLane(laneId: string): DirectorLaneSnapshot {
    return (
      this.lanes.get(laneId) ?? {
        laneId,
        laneAlias: '',
        hardware: null,
        safetyState: null,
        rangeOfficerRequest: null,
        qualificationMalfunctionSignal: null,
        estComplaintSignal: null,
        lastRawShot: null,
        lastSeenAt: new Date(0).toISOString(),
        ...EMPTY_COMPETITION_LANE_DATA,
      }
    );
  }

  updateCompetitionLane(
    competitionId: string,
    laneId: string,
    patch: Partial<CompetitionLaneData>,
    lastSeenAt?: string,
  ): void {
    let dataByLane = this.competitionLaneData.get(competitionId);
    if (!dataByLane) {
      dataByLane = new Map();
      this.competitionLaneData.set(competitionId, dataByLane);
    }
    const currentData = dataByLane.get(laneId) ?? EMPTY_COMPETITION_LANE_DATA;
    const updatedData = { ...currentData, ...patch };
    dataByLane.set(laneId, updatedData);
    this.updateCompetitionLaneSnapshotRevision(competitionId, laneId, patch);

    const currentLane = this.getOrCreateLane(laneId);
    const laneCompetitionId = this.getCompetitionIdForLane(laneId);
    this.lanes.set(laneId, {
      ...currentLane,
      ...(laneCompetitionId === competitionId ? updatedData : {}),
      ...(lastSeenAt ? { lastSeenAt } : {}),
    });
    this.onStateChanged();
    this.notifyCompetitionLaneSnapshotListeners();
  }

  private updateCompetitionLaneSnapshotRevision(
    competitionId: string,
    laneId: string,
    patch: Partial<CompetitionLaneData>,
  ): void {
    const updatesCompetitionState = Object.prototype.hasOwnProperty.call(patch, 'competitionState');
    const updatesScore = Object.prototype.hasOwnProperty.call(patch, 'score');
    if (!updatesCompetitionState && !updatesScore) return;

    let revisionsByLane = this.competitionLaneSnapshotRevisions.get(competitionId);
    if (!revisionsByLane) {
      revisionsByLane = new Map();
      this.competitionLaneSnapshotRevisions.set(competitionId, revisionsByLane);
    }
    const current = revisionsByLane.get(laneId) ?? { competitionState: 0, score: 0 };
    revisionsByLane.set(laneId, {
      competitionState: updatesCompetitionState ? ++this.nextCompetitionLaneSnapshotRevision : current.competitionState,
      score: updatesScore ? ++this.nextCompetitionLaneSnapshotRevision : current.score,
    });
  }

  captureCompetitionLaneSnapshotRevisions(
    competitionId: string,
    laneIds: string[],
  ): Map<string, CompetitionLaneSnapshotRevision> {
    const revisionsByLane = this.competitionLaneSnapshotRevisions.get(competitionId);
    return new Map(
      laneIds.map((laneId) => {
        const revision = revisionsByLane?.get(laneId) ?? { competitionState: 0, score: 0 };
        return [laneId, { ...revision }];
      }),
    );
  }

  private getFinalLaneSnapshotErrors(
    competitionId: string,
    laneIds: string[],
    baseline: Map<string, CompetitionLaneSnapshotRevision>,
    finalSnapshotCommandId: string | undefined,
  ): Map<string, string> {
    const competition = this.competitions.get(competitionId);
    const dataByLane = this.competitionLaneData.get(competitionId);
    const revisionsByLane = this.competitionLaneSnapshotRevisions.get(competitionId);
    const errors = new Map<string, string>();
    // A retry of MATCH_COMPLETE does not broadcast again. All retained pairs must still
    // belong to the same finish command, even if the Director has restarted.
    let commandId = finalSnapshotCommandId;

    for (const laneId of laneIds) {
      const initial = baseline.get(laneId) ?? { competitionState: 0, score: 0 };
      const current = revisionsByLane?.get(laneId) ?? { competitionState: 0, score: 0 };
      const data = dataByLane?.get(laneId);
      if (current.competitionState <= initial.competitionState) {
        errors.set(laneId, `Lane ${laneId} did not publish its final competition state`);
        continue;
      }
      if (data?.competitionState?.phase !== 'FINISHED') {
        errors.set(laneId, `Lane ${laneId} did not publish a FINISHED competition state`);
        continue;
      }
      commandId ??= data.competitionState.finalSnapshotCommandId;
      if (!commandId || data.competitionState.finalSnapshotCommandId !== commandId) {
        errors.set(laneId, `Lane ${laneId} did not publish state for the current finish command`);
        continue;
      }
      if (current.score <= initial.score || !data.score) {
        errors.set(laneId, `Lane ${laneId} did not publish its final score`);
        continue;
      }
      if (data.score.finalSnapshotCommandId !== commandId) {
        errors.set(laneId, `Lane ${laneId} did not publish a score for the current finish command`);
        continue;
      }
      if (data.score.sessionId !== data.competitionState.sessionId) {
        errors.set(laneId, `Lane ${laneId} published final state and score for different sessions`);
        continue;
      }
      if (competition && data.score.acc !== competition.acc) {
        errors.set(
          laneId,
          `Lane ${laneId} published ${data.score.acc} scoring mode for a ${competition.acc} competition`,
        );
      }
    }

    return errors;
  }

  waitForFreshFinalLaneSnapshots(
    competitionId: string,
    laneIds: string[],
    baseline: Map<string, CompetitionLaneSnapshotRevision>,
    finalSnapshotCommandId: string | undefined,
  ): Promise<{ errors: Map<string, string>; lanes: CompetitionResultLane[] }> {
    return this.waitForLaneSnapshots(
      () => {
        const errors = this.getFinalLaneSnapshotErrors(competitionId, laneIds, baseline, finalSnapshotCommandId);
        // Capture the same values we validated, before any subsequent retained delivery.
        return { errors, lanes: errors.size ? [] : this.getCompetitionResultLanes(competitionId, laneIds) };
      },
      ({ errors }) => errors.size === 0,
    );
  }

  /**
   * State publications are independent of command acknowledgements. Waiting on
   * the snapshot stream removes a transport race between a series transition
   * and the subsequent absolute-time target command.
   */
  waitForTimedTargetLaneReadiness(
    competitionId: string,
    laneIds: readonly string[],
    stageIndex: number,
    seriesIndex: number,
  ): Promise<string[]> {
    const findNotReady = (): string[] =>
      laneIds.filter((laneId) => {
        const lane = this.lanes.get(laneId)?.competitionState;
        return (
          lane?.competitionId !== competitionId ||
          lane.phase !== 'MATCH' ||
          lane.currentStage.index !== stageIndex ||
          lane.currentSeries.index !== seriesIndex ||
          lane.awaitingSeriesStart === true
        );
      });

    return this.waitForLaneSnapshots(findNotReady, (notReady) => notReady.length === 0);
  }

  /**
   * Re-evaluates on every competition Lane update until the result is complete, or returns the last
   * evaluation when the command timeout ends the wait.
   */
  private waitForLaneSnapshots<T>(evaluate: () => T, isComplete: (result: T) => boolean): Promise<T> {
    return new Promise((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (result: T): void => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        this.competitionLaneSnapshotListeners.delete(check);
        this.pendingSnapshotWaits.delete(cancel);
        resolve(result);
      };
      const cancel = (): void => finish(evaluate());
      const check = (): void => {
        const result = evaluate();
        if (isComplete(result)) finish(result);
      };

      this.competitionLaneSnapshotListeners.add(check);
      this.pendingSnapshotWaits.add(cancel);
      timer = setTimeout(cancel, this.commandTimeoutMs);
      timer.unref?.();
      check();
    });
  }

  private notifyCompetitionLaneSnapshotListeners(): void {
    for (const listener of [...this.competitionLaneSnapshotListeners]) listener();
  }

  projectCompetitionLaneData(): void {
    // Resolve ownership once, then keep the original insertion order when adding new Lanes.
    const ownerByLane = new Map<string, string>();
    for (const competition of this.getCompetitions()) {
      for (const laneId of competition.laneIds) {
        if (!ownerByLane.has(laneId)) ownerByLane.set(laneId, competition.competitionId);
      }
    }

    for (const [laneId, lane] of this.lanes) {
      const competitionId = ownerByLane.get(laneId);
      const data = competitionId ? this.competitionLaneData.get(competitionId)?.get(laneId) : undefined;
      this.lanes.set(laneId, { ...lane, ...(data ?? EMPTY_COMPETITION_LANE_DATA) });
    }

    for (const state of this.competitions.values()) {
      const dataByLane = this.competitionLaneData.get(state.competitionId);
      for (const laneId of state.laneIds) {
        if (this.lanes.has(laneId) || ownerByLane.get(laneId) !== state.competitionId) continue;
        const data = dataByLane?.get(laneId);
        this.lanes.set(laneId, { ...this.getOrCreateLane(laneId), ...(data ?? {}) });
      }
    }
  }

  getCompetitionIdForLane(laneId: string): string | null {
    return this.getMostRecentCompetitionId((competition) => competition.laneIds.includes(laneId));
  }

  /** Latest published matching competition; equal publication times are ordered by competition ID. */
  getMostRecentCompetitionId(predicate: (competition: CompetitionStatePayload) => boolean = () => true): string | null {
    let latest: CompetitionStatePayload | undefined;
    for (const competition of this.competitions.values()) {
      if (predicate(competition) && (!latest || newestFirst(competition, latest) < 0)) latest = competition;
    }
    return latest?.competitionId ?? null;
  }

  /** Keeps the first delivery of a competition shot in the history and as the Lane's last shot. */
  observeCompetitionShot(shot: CompetitionShotPayload): void {
    const { competitionId, laneId, shotId } = shot;
    let shotsByLane = this.competitionShots.get(competitionId);
    let shots = shotsByLane?.get(laneId);
    // Other Lanes can evict this ID from the bounded broker cache while its original is still in the result.
    if (shots?.has(shotId) || !this.rememberShot(shotId)) return;
    if (!shotsByLane) {
      shotsByLane = new Map();
      this.competitionShots.set(competitionId, shotsByLane);
    }
    if (!shots) {
      shots = new Map();
      shotsByLane.set(laneId, shots);
    }
    shots.set(shotId, shot);
    this.updateCompetitionLane(competitionId, laneId, { lastCompetitionShot: shot }, shot.publishedAt);
  }

  clearCompetitionShotHistory(competitionId: string, laneId: string): void {
    this.competitionShots.get(competitionId)?.delete(laneId);
    this.updateCompetitionLane(competitionId, laneId, { lastCompetitionShot: null });
  }

  private getCompetitionResultLanes(competitionId: string, laneIds: string[]): CompetitionResultLane[] {
    if (!this.competitions.has(competitionId)) throw new Error(`MQTT competition not found: ${competitionId}`);
    const dataByLane = this.competitionLaneData.get(competitionId);
    const shotsByLane = this.competitionShots.get(competitionId);
    return laneIds
      .filter((laneId) => !this.competitions.get(competitionId)?.transferredSourceLaneIds?.includes(laneId))
      .map((laneId) => ({
        laneId,
        assignment: dataByLane?.get(laneId)?.assignment ?? null,
        score: dataByLane?.get(laneId)?.score ?? null,
        shots: [...(shotsByLane?.get(laneId)?.values() ?? [])]
          .filter((shot) => shot.scored && shot.isRecorded)
          .sort(
            (a, b) =>
              a.stageIndex - b.stageIndex ||
              a.seriesIndex - b.seriesIndex ||
              a.shotNumberInSeries - b.shotNumberInSeries ||
              Date.parse(a.publishedAt) - Date.parse(b.publishedAt),
          ),
      }));
  }

  rememberShot(shotId: string): boolean {
    if (this.seenShotIds.has(shotId)) return false;
    this.seenShotIds.add(shotId);
    this.seenShotQueue.push(shotId);
    if (this.seenShotQueue.length > 10_000) {
      const oldest = this.seenShotQueue.shift();
      if (oldest) this.seenShotIds.delete(oldest);
    }
    return true;
  }
}
