// SPDX-License-Identifier: Apache-2.0
import { compareUtcInstants } from '@/main/domain/compareUtcInstants';
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

import { hasCurrentScore, hasResetScore, retainedVistaLane, scoreWasReset, type ScoredLane } from './VistaLaneStreams';
import { directorVistaDefinition } from './directorVistaDefinition';
import { VistaObservedSessions } from './VistaObservedSessions';
import { VistaObservationIndex } from './VistaObservationIndex';
import type { VistaSourceHistory } from './VistaSourceHistory';
import type { Competition, Lane, SavedSource } from './VistaSourceModel';
import type { IVistaSourceStore, SavedSourceRow } from './VistaSourceStore';

const unconfirmedReplacementReason = 'An unconfirmed Lane session replacement requires source synchronization';

/**
 * Records MQTT control snapshots into saved Vista subjects: each competition's Lane streams, session continuity
 * across stage changes and reserve transfers, and the archive of a run before an acknowledged reset.
 */
export class VistaSourceRecorder {
  private latestControlSnapshot: MqttControlSnapshotDto | null = null;
  private transferRevision = 0;

  constructor(
    private readonly store: IVistaSourceStore,
    private readonly history: VistaSourceHistory,
  ) {
    // A persisted connection flag cannot confirm the upstream connection in a new Director process.
    this.store.transaction(() => {
      for (const { id, source } of this.store.sources()) {
        if (source.competition.finishedAt) continue;
        source.upstreamConnected = false;
        source.confirmedLaneIds = [];
        this.store.saveSource(id, source);
      }
    });
  }

  /**
   * Synchronous event capture also retains prior competitions when physical Lanes are reused. The saved
   * sources are read once per observation and kept in step with every write it makes.
   */
  observe(snapshot: MqttControlSnapshotDto): void {
    this.store.transaction(() => {
      const rows = this.store.sources();
      this.disconnectUnreportedSources(snapshot, rows);
      const saved = new VistaObservationIndex(rows);
      for (const competition of snapshot.competitions) this.observeCompetition(snapshot, competition, saved);
    });
    this.latestControlSnapshot = structuredClone(snapshot);
    this.transferRevision = this.history.transferRevision();
  }

  /** Replays the latest observation once a reserve transfer completed since it was recorded. */
  refreshCompletedTransfers(): void {
    // Lane publishes its transferred state before Director persists TARGET_ACTIVE.
    // Replay only a locally observed snapshot, without waiting for another shot or command.
    if (this.latestControlSnapshot && this.history.transferRevision() !== this.transferRevision)
      this.observe(this.latestControlSnapshot);
  }

  /** A running competition that the connected upstream no longer reports cannot stay confirmed. */
  private disconnectUnreportedSources(snapshot: MqttControlSnapshotDto, saved: readonly SavedSourceRow[]): void {
    const reported = new Set(snapshot.competitions.map((competition) => competition.competitionId));
    for (const { id, source } of saved) {
      if (snapshot.connected && reported.has(source.competition.competitionId)) continue;
      if (source.upstreamConnected && !source.competition.finishedAt) {
        source.upstreamConnected = false;
        source.confirmedLaneIds = [];
        this.store.saveSource(id, source);
      }
    }
  }

  private observeCompetition(
    snapshot: MqttControlSnapshotDto,
    competition: Competition,
    saved: VistaObservationIndex,
  ): void {
    const previousRow = saved.latest(competition.competitionId);
    const previous = previousRow?.source ?? null;
    if (previous && compareUtcInstants(previous.competition.publishedAt, competition.publishedAt) > 0) return;
    const resetCommand = previous ? this.acknowledgedReset(snapshot, competition, previous, saved) : null;
    const reset = resetCommand?.commandId ?? null;
    const subjectId = reset
      ? `${competition.competitionId}:reset:${reset}`
      : (previousRow?.id ?? competition.competitionId);
    const resetLanes = resetCommand?.lanes ?? [];
    const shotWindows =
      resetCommand && previousRow
        ? this.archiveBeforeReset(previousRow, resetLanes, saved)
        : { ...previous?.shotWindows };
    const { lanes, observedFromStart, confirmedLaneIds, unconfirmedReplacement, sessionHistory, observedSeriesCounts } =
      this.mergeLanes(snapshot, competition, previous, resetLanes);
    const { definition, reason } = this.resolveDefinition(competition, previous);
    const eventDetails = this.eventDetails(competition.competitionId, lanes, previous);
    const source: SavedSource = {
      upstreamConnected: snapshot.connected,
      confirmedLaneIds,
      resetCommandId: reset ?? previous?.resetCommandId ?? null,
      sessionHistory,
      observedSeriesCounts,
      shotWindows,
      frozenShotIds: null,
      frozenOperations: null,
      excludedResultIds: this.resultExclusions(previous, !!reset),
      competition,
      lanes,
      observedFromStart,
      definition,
      reason: unconfirmedReplacement ? unconfirmedReplacementReason : reason,
      ...eventDetails,
    };
    if (reset || !previous || JSON.stringify(source) !== JSON.stringify(previous)) {
      this.store.upsertSource(subjectId, source);
      saved.record(subjectId, source);
    }
  }

  /** Use a reported event only when the participating Lanes identify one unambiguous event. */
  private reportedEventId(lanes: readonly Lane[]): string | undefined {
    const ids = new Set<string>();
    for (const lane of lanes) {
      const athleteId = lane.assignment?.athlete?.id;
      if (athleteId == null) continue;
      const eventId = this.history.participant(athleteId)?.eventId;
      if (eventId != null) ids.add(eventId);
    }
    return ids.size === 1 ? ids.values().next().value : undefined;
  }

  private eventDetails(
    competitionId: string,
    lanes: readonly Lane[],
    previous: SavedSource | null,
  ): Pick<SavedSource, 'eventId' | 'eventName' | 'championship' | 'relay'> {
    const eventId = this.reportedEventId(lanes) ?? previous?.eventId ?? null;
    const event = eventId ? this.history.eventLabels(eventId) : undefined;
    const relay = eventId ? this.history.resultRelay(eventId, competitionId) : undefined;
    return {
      eventId,
      eventName: event?.name ?? previous?.eventName ?? null,
      championship: event?.championship ?? previous?.championship ?? null,
      relay: relay !== undefined ? String(relay) : (previous?.relay ?? null),
    };
  }

  /** A reset keeps earlier exclusions and adds the results linked before the new run. */
  private resultExclusions(previous: SavedSource | null, reset: boolean): string[] {
    const excluded = previous?.excludedResultIds ?? [];
    if (!reset || !previous) return excluded;
    return [...new Set([...excluded, ...this.history.resultLinks(previous).map((result) => result.id)])];
  }

  /** The reset-session command this snapshot acknowledges as starting a new run of the competition. */
  private acknowledgedReset(
    snapshot: MqttControlSnapshotDto,
    competition: Competition,
    previous: SavedSource,
    saved: VistaObservationIndex,
  ): { commandId: string; lanes: ScoredLane[] } | null {
    const command = snapshot.lastCommand;
    if (
      command?.action !== 'reset-session' ||
      command.competitionId !== competition.competitionId ||
      !command.success ||
      competition.phase !== 'NOT_STARTED' ||
      competition.finishedAt !== null ||
      // A delayed duplicate can refer to any archived run, including one from a previous Director process.
      saved.hasReset(competition.competitionId, command.commandId)
    )
      return null;

    // Both retained streams must survive the same ordering checks as mergeLanes before freezing a run.
    const lanes: ScoredLane[] = [];
    for (const { laneId, status } of command.lanes) {
      if (status !== 'done' || !competition.laneIds.includes(laneId)) return null;
      const lane = snapshot.lanes.find((candidate) => candidate.laneId === laneId);
      const prior = previous.lanes.find((candidate) => candidate.laneId === laneId);
      if (!hasResetScore(competition, lane, prior)) return null;
      lanes.push(lane);
    }
    return lanes.length ? { commandId: command.commandId, lanes } : null;
  }

  /**
   * Freezes the run before a reset: the reset Lanes' shot windows close at their reset score, and the
   * archive keeps its shots and operations. Returns the shot windows of the new run.
   */
  private archiveBeforeReset(
    row: SavedSourceRow,
    resetLanes: readonly ScoredLane[],
    saved: VistaObservationIndex,
  ): SavedSource['shotWindows'] {
    const previous = row.source;
    const shotWindows = { ...previous.shotWindows };
    const archivedWindows = { ...previous.shotWindows };
    for (const lane of resetLanes) {
      const boundary = lane.score.publishedAt;
      archivedWindows[lane.laneId] = { after: archivedWindows[lane.laneId]?.after ?? null, before: boundary };
      shotWindows[lane.laneId] = { after: boundary, before: null };
    }
    const archived = { ...previous, shotWindows: archivedWindows };
    const frozenShotIds = [...new Set(this.history.observations(archived).map((shot) => shot.shotId))];
    const archive: SavedSource = {
      ...previous,
      shotWindows: archivedWindows,
      frozenShotIds,
      frozenOperations: this.history.operations(previous.competition.competitionId),
      upstreamConnected: false,
      reason: previous.reason === unconfirmedReplacementReason ? null : previous.reason,
    };
    this.store.saveSource(row.id, archive);
    saved.record(row.id, archive);
    return shotWindows;
  }

  /**
   * Merges each joined Lane's retained streams into the saved Lanes. A new Lane session continues the
   * saved one only after a reset, a forward stage change or a completed reserve transfer; otherwise
   * the Lane keeps its saved data and the source needs synchronization.
   */
  private mergeLanes(
    snapshot: MqttControlSnapshotDto,
    competition: Competition,
    previous: SavedSource | null,
    resetLanes: readonly ScoredLane[],
  ) {
    let unconfirmedReplacement = false;
    const members = new Set(competition.laneIds);
    const lanes = new Map(
      (previous?.lanes ?? []).filter((lane) => members.has(lane.laneId)).map((lane) => [lane.laneId, lane]),
    );
    const confirmedLaneIds: string[] = [];
    const resets = new Set<Lane>(resetLanes);
    const sessions = new VistaObservedSessions(
      previous,
      resetLanes,
      this.history.completedTransfers(competition.competitionId),
    );
    for (const lane of snapshot.lanes) {
      if (!members.has(lane.laneId)) continue;
      const prior = lanes.get(lane.laneId);
      const next = retainedVistaLane(competition.competitionId, lane, prior);
      if (!next) continue;
      const reset = resets.has(lane);
      if ((!reset && scoreWasReset(competition, prior, next)) || !sessions.record(prior, next, reset)) {
        unconfirmedReplacement = true;
        continue;
      }
      lanes.set(lane.laneId, next);
      if (
        snapshot.connected &&
        hasCurrentScore(competition, lane) &&
        next.competitionState.sessionId === lane.competitionState.sessionId
      )
        confirmedLaneIds.push(lane.laneId);
    }
    return {
      lanes: [...lanes.values()],
      ...sessions.fields(),
      confirmedLaneIds,
      unconfirmedReplacement,
    };
  }

  /** A definition change within one competition makes the subject unsupported. */
  private resolveDefinition(
    competition: Competition,
    previous: SavedSource | null,
  ): Pick<SavedSource, 'definition' | 'reason'> {
    let definition = previous?.definition ?? null;
    let reason = previous?.reason ?? null;
    try {
      const current = directorVistaDefinition(competition, this.history.registry);
      if (definition && current.fingerprint !== definition.fingerprint)
        throw new Error('The definition changed within this competition');
      definition = current;
      reason = null;
    } catch (error) {
      reason = error instanceof Error ? error.message : String(error);
    }
    return { definition, reason };
  }
}
