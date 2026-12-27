// SPDX-License-Identifier: Apache-2.0
import { compareUtcInstants } from '@/main/domain/compareUtcInstants';
import type { MqttControlSnapshotDto } from '@/shared/ipc/contracts';

import { directorVistaDefinition } from './directorVistaDefinition';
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
      const saved = this.store.sources();
      this.disconnectUnreportedSources(snapshot, saved);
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
    for (const { id, source } of saved) {
      if (
        snapshot.connected &&
        snapshot.competitions.some((competition) => competition.competitionId === source.competition.competitionId)
      )
        continue;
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
    saved: SavedSourceRow[],
  ): void {
    const previousRow = [...saved]
      .reverse()
      .find((row) => row.source.competition.competitionId === competition.competitionId);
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
    const sessionHistory = { ...previous?.sessionHistory };
    const observedSeriesCounts = { ...previous?.observedSeriesCounts };
    for (const lane of resetLanes) {
      const session = lane.competitionState!.sessionId;
      sessionHistory[session] = [session];
      for (const key of Object.keys(observedSeriesCounts))
        if (key.startsWith(`${session}:`)) delete observedSeriesCounts[key];
    }
    const { lanes, observedFromStart, confirmedLaneIds, unconfirmedReplacement } = this.mergeLanes(
      snapshot,
      competition,
      previous,
      resetLanes,
      sessionHistory,
      observedSeriesCounts,
    );
    const { definition, reason } = this.resolveDefinition(competition, previous);
    const participants = lanes.flatMap((lane) => lane.assignment?.athlete?.id ?? []);
    const eventIds = [...new Set(participants.flatMap((id) => this.history.participant(id)?.eventId ?? []))];
    const eventId = eventIds.length === 1 ? eventIds[0]! : (previous?.eventId ?? null);
    const event = eventId ? this.history.eventLabels(eventId) : undefined;
    const relay = eventId ? this.history.resultRelay(eventId, competition.competitionId) : undefined;
    const source: SavedSource = {
      upstreamConnected: snapshot.connected,
      confirmedLaneIds,
      resetCommandId: reset ?? previous?.resetCommandId ?? null,
      sessionHistory,
      observedSeriesCounts,
      shotWindows,
      frozenShotIds: null,
      frozenOperations: null,
      excludedResultIds:
        reset && previous
          ? [
              ...new Set([
                ...(previous.excludedResultIds ?? []),
                ...this.history.resultLinks(previous).map((result) => result.id),
              ]),
            ]
          : (previous?.excludedResultIds ?? []),
      competition,
      lanes,
      observedFromStart,
      definition,
      reason: unconfirmedReplacement ? unconfirmedReplacementReason : reason,
      eventId,
      eventName: event?.name ?? previous?.eventName ?? null,
      championship: event?.championship ?? previous?.championship ?? null,
      relay: relay !== undefined ? String(relay) : (previous?.relay ?? null),
    };
    if (reset || !previous || JSON.stringify(source) !== JSON.stringify(previous)) {
      this.store.upsertSource(subjectId, source);
      // An upsert keeps an existing row's place; a new subject is the competition's latest row.
      const existing = saved.find((row) => row.id === subjectId);
      if (existing) existing.source = source;
      else saved.push({ id: subjectId, source });
    }
  }

  /** The reset-session command this snapshot acknowledges as starting a new run of the competition. */
  private acknowledgedReset(
    snapshot: MqttControlSnapshotDto,
    competition: Competition,
    previous: SavedSource,
    saved: readonly SavedSourceRow[],
  ): { commandId: string; lanes: Lane[] } | null {
    const command = snapshot.lastCommand;
    if (
      command?.action !== 'reset-session' ||
      command.competitionId !== competition.competitionId ||
      !command.success ||
      competition.phase !== 'NOT_STARTED' ||
      competition.finishedAt !== null ||
      // A delayed duplicate can refer to any archived run, including one from a previous Director process.
      saved.some(
        ({ source }) =>
          source.competition.competitionId === competition.competitionId && source.resetCommandId === command.commandId,
      )
    )
      return null;

    // Both retained streams must survive the same ordering checks as mergeLanes before freezing a run.
    const lanes: Lane[] = [];
    for (const { laneId, status } of command.lanes) {
      if (status !== 'done' || !competition.laneIds.includes(laneId)) return null;
      const lane = snapshot.lanes.find((candidate) => candidate.laneId === laneId);
      const prior = previous.lanes.find((candidate) => candidate.laneId === laneId);
      if (
        lane?.competitionState?.competitionId !== competition.competitionId ||
        lane.score?.competitionId !== competition.competitionId ||
        lane.score.sessionId !== lane.competitionState.sessionId ||
        lane.score.acc !== competition.acc ||
        lane.score.totalShotCount !== 0 ||
        (prior?.competitionState &&
          compareUtcInstants(prior.competitionState.publishedAt, lane.competitionState.publishedAt) > 0) ||
        (prior?.score && compareUtcInstants(prior.score.publishedAt, lane.score.publishedAt) > 0)
      )
        return null;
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
    resetLanes: readonly Lane[],
    saved: SavedSourceRow[],
  ): SavedSource['shotWindows'] {
    const previous = row.source;
    const shotWindows = { ...previous.shotWindows };
    const archivedWindows = { ...previous.shotWindows };
    for (const lane of resetLanes) {
      const boundary = lane.score!.publishedAt;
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
    saved[saved.indexOf(row)] = { id: row.id, source: archive };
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
    resetLanes: readonly Lane[],
    sessionHistory: SavedSource['sessionHistory'],
    observedSeriesCounts: SavedSource['observedSeriesCounts'],
  ): Pick<SavedSource, 'lanes' | 'observedFromStart' | 'confirmedLaneIds'> & { unconfirmedReplacement: boolean } {
    let unconfirmedReplacement = false;
    const lanes = new Map(
      (previous?.lanes ?? [])
        .filter((lane) => competition.laneIds.includes(lane.laneId))
        .map((lane) => [lane.laneId, lane]),
    );
    const observedFromStart = new Set(previous?.observedFromStart ?? []);
    const confirmedLaneIds: string[] = [];
    const completedTransfers = this.history.completedTransfers(competition.competitionId);
    for (const lane of snapshot.lanes) {
      if (!competition.laneIds.includes(lane.laneId)) continue;
      if (lane.competitionState?.competitionId !== competition.competitionId) continue;
      const prior = lanes.get(lane.laneId);
      const reset = resetLanes.includes(lane);
      const next = {
        ...lane,
        score: lane.score?.competitionId === competition.competitionId ? lane.score : null,
        assignment: lane.assignment?.competitionId === competition.competitionId ? lane.assignment : null,
      };

      for (const key of ['competitionState', 'score', 'assignment', 'safetyState'] as const) {
        const oldValue = prior?.[key];
        const newValue = next[key];
        if (oldValue && (!newValue || compareUtcInstants(oldValue.publishedAt, newValue.publishedAt) > 0)) {
          // Each upstream retained stream has its own publication timestamp.
          Object.assign(next, { [key]: oldValue });
        }
      }
      if (
        !reset &&
        competition.phase === 'NOT_STARTED' &&
        prior?.score &&
        prior.score.totalShotCount > 0 &&
        next.score?.totalShotCount === 0 &&
        next.score.sessionId === prior.score.sessionId
      ) {
        unconfirmedReplacement = true;
        continue;
      }
      const state = next.competitionState;
      const priorState = prior?.competitionState;
      if (state) {
        sessionHistory[state.sessionId] ??= [state.sessionId];
        if (priorState && priorState.sessionId !== state.sessionId) {
          // Retirement clears the source assignment before the target publishes its state.
          // Continuity is established by the acknowledged saved bundle, not that live assignment.
          const confirmedTransfer = completedTransfers.some(
            (transfer) =>
              transfer.destinationLaneId === lane.laneId &&
              transfer.sessionId === state.sessionId &&
              transfer.athleteId === next.assignment?.athlete?.id,
          );
          const forwardStage =
            !confirmedTransfer &&
            !priorState.currentStage.scored &&
            state.currentStage.scored &&
            state.currentStage.index > priorState.currentStage.index &&
            prior?.assignment?.athlete?.id === next.assignment?.athlete?.id;
          if (forwardStage) {
            sessionHistory[state.sessionId] = [
              ...(sessionHistory[priorState.sessionId] ?? [priorState.sessionId]),
              state.sessionId,
            ];
            if (
              observedFromStart.has(priorState.sessionId) &&
              ['SIGHTING_COMPLETE', 'STAGE_COMPLETE', 'SERIES_COMPLETE'].includes(priorState.phase)
            )
              observedFromStart.add(state.sessionId);
          } else if (!reset && !confirmedTransfer) {
            unconfirmedReplacement = true;
            continue;
          }
        }
        const key = `${state.sessionId}:${state.currentStage.index}:${state.currentSeries.index}`;
        observedSeriesCounts[key] = Math.max(observedSeriesCounts[key] ?? 0, state.currentSeries.shotsRecorded);
      }
      lanes.set(lane.laneId, next);
      // Retained state and score arrive independently after the MQTT read model is cleared.
      // Saved streams remain displayable, but cannot substitute for either current stream.
      if (
        snapshot.connected &&
        state?.sessionId === lane.competitionState.sessionId &&
        lane.score?.competitionId === competition.competitionId &&
        lane.score.sessionId === state.sessionId &&
        lane.score.acc === competition.acc
      )
        confirmedLaneIds.push(lane.laneId);
      if (
        state &&
        state.phase === 'READY' &&
        state.currentSeries.shotsRecorded === 0 &&
        (!next.score || next.score.totalShotCount === 0)
      ) {
        observedFromStart.add(state.sessionId);
      }
    }
    return {
      lanes: [...lanes.values()],
      observedFromStart: [...observedFromStart],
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
