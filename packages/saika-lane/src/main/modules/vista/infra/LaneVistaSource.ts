// SPDX-License-Identifier: Apache-2.0
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';

import { replaceFile } from '@sasakiuri/saika-platform/files';
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import {
  parseVistaSourcePath,
  VistaSnapshotSchema,
  type VistaCatalog,
  type VistaIdentity,
  type VistaSnapshot,
} from '@sasakiuri/saika-protocol/Vista';
import { canonicalJson } from '@sasakiuri/saika-rules';

import type {
  ICompetitionCatalog,
  ICompetitionRepository,
} from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ICompetitionTimer } from '@/main/modules/competition/domain/ICompetitionTimer';
import type { ICompetitionInterruptionControl } from '@/main/modules/competition-interruption';
import type { ICompetitionShootOffShotOutbox, ICompetitionShootOffControl } from '@/main/modules/competition-shoot-off';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { Session } from '@/main/modules/session/domain/Session';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { errorMessage } from '@/shared/errors/errorMessage';

import { nextVistaRun, changedVistaArchives, type LaneVistaArchive } from '../application/LaneVistaArchive';
import { laneVistaDefinition, projectLaneVista, type LaneVistaShotContext } from '../application/LaneVistaProjection';
import { readVistaLaneAlias } from '../application/readVistaLaneAlias';
import { selectVistaClock } from '../application/selectVistaClock';

/** A durable read model. This class has no competition command or target connection dependency. */
export class LaneVistaSource {
  private readonly snapshots = new Map<string, VistaSnapshot>();
  private readonly current = new Map<string, LaneVistaArchive>();
  private readonly unsupported = new Map<string, VistaCatalog['subjects'][number]>();
  private readonly captureErrors = new Map<string, VistaCatalog['subjects'][number]>();
  private readonly rejectedArchives = new Map<string, VistaCatalog['subjects'][number]>();
  private readonly blockedFiles = new Set<string>();
  private readonly blockedCompetitions = new Set<string>();
  private readonly refreshes = new SerialQueue();
  private pendingRefresh: { ids: Set<string> | null; promise: Promise<void> } | null = null;
  private archiveError: string | null = null;
  private refreshError: string | null = null;
  private disposed = false;

  constructor(
    private readonly options: {
      identity: VistaIdentity;
      directory: string;
      laneIdentity: Pick<LaneIdentity, 'laneAlias' | 'laneNumber'>;
      competitions: ICompetitionRepository;
      catalog: ICompetitionCatalog;
      sessions: ISessionRepository;
      timer: Pick<ICompetitionTimer, 'sample'>;
      readShotContexts: (competitionId: string, session: Session) => ReadonlyMap<string, LaneVistaShotContext>;
      interruptions: Pick<ICompetitionInterruptionControl, 'get'>;
      shootOffs: Pick<ICompetitionShootOffControl, 'getState'>;
      shootOffShots: Pick<ICompetitionShootOffShotOutbox, 'iterationsByShot'>;
    },
  ) {
    mkdirSync(options.directory, { recursive: true, mode: 0o700 });
    const restoredSubjects: Array<{ competitionId: string; subjectId: string }> = [];
    for (const file of readdirSync(options.directory).filter((name) => name.endsWith('.json'))) {
      let competitionId: string | undefined;
      try {
        const archive = JSON.parse(readFileSync(join(options.directory, file), 'utf8')) as LaneVistaArchive;
        if (typeof archive?.competitionId === 'string' && archive.competitionId.length <= 256)
          competitionId = archive.competitionId;
        if (
          typeof archive.competitionId !== 'string' ||
          !archive.competitionId ||
          !Number.isSafeInteger(archive.incarnation) ||
          archive.incarnation < 0 ||
          !Array.isArray(archive.sessionIds) ||
          archive.sessionIds.some((id) => typeof id !== 'string')
        )
          throw new Error('Invalid Vista archive');
        const snapshot = VistaSnapshotSchema.parse(archive.snapshot);
        if (snapshot.sourceId !== options.identity.sourceId) throw new Error('Archive belongs to a different source');
        archive.snapshot = snapshot;
        this.snapshots.set(snapshot.subjectId, snapshot);
        restoredSubjects.push({ competitionId: archive.competitionId, subjectId: snapshot.subjectId });
        if ((this.current.get(archive.competitionId)?.incarnation ?? -1) < archive.incarnation)
          this.current.set(archive.competitionId, archive);
      } catch {
        this.archiveError = 'A saved Vista archive is unreadable; the file has been retained for recovery.';
        this.blockedFiles.add(file);
        if (competitionId) this.blockedCompetitions.add(competitionId);
        const encoded = file.slice(0, -'.json'.length);
        const subjectId = Buffer.from(encoded, 'hex').toString('utf8');
        if (subjectId && Buffer.from(subjectId).toString('hex') === encoded) {
          // The filename identifies the protected subject even if its JSON is truncated.
          this.blockedCompetitions.add(subjectId);
          this.rejectedArchives.set(subjectId, {
            id: subjectId,
            label: 'Saved Vista archive unavailable',
            eventCode: 'Unsupported',
            competition: null,
            relay: null,
            availability: 'unsupported',
            reason: this.archiveError,
          });
        }
      }
    }
    for (const { competitionId, subjectId } of restoredSubjects) {
      if (!this.blockedCompetitions.has(competitionId)) continue;
      const snapshot = this.snapshots.get(subjectId)!;
      this.rejectedArchives.set(subjectId, {
        id: subjectId,
        label: snapshot.label,
        eventCode: snapshot.definition.eventCode,
        competition: snapshot.definition.name,
        relay: null,
        availability: 'unsupported',
        reason: 'A saved archive for this competition is unreadable; its data cannot be confirmed.',
      });
    }
    for (const [id, subject] of this.rejectedArchives) this.unsupported.set(id, subject);
  }

  getError(): string | null {
    return this.refreshError ?? this.archiveError ?? this.captureErrors.values().next().value?.reason ?? null;
  }

  dispose(): void {
    this.disposed = true;
    this.pendingRefresh = null;
  }

  refresh(competitionId?: string): Promise<void> {
    if (this.disposed) return Promise.resolve();
    if (this.pendingRefresh) {
      if (competitionId === undefined) this.pendingRefresh.ids = null;
      else this.pendingRefresh.ids?.add(competitionId);
      return this.pendingRefresh.promise;
    }
    const request = {
      ids: competitionId === undefined ? null : new Set([competitionId]),
      promise: this.refreshes.run(async () => {
        // Let serial data and IPC run before projection work. Events arriving
        // during a capture schedule a subsequent pass; pending events share one.
        await setImmediate();
        this.pendingRefresh = null;
        if (this.disposed) return;
        await this.capture(request.ids);
        this.refreshError = null;
      }),
    };
    this.pendingRefresh = request;
    // Recorded before the next queued pass starts, as that pass clears it on success.
    void request.promise.catch((error: unknown) => {
      this.refreshError = errorMessage(error, 'Vista snapshot persistence failed');
    });
    return request.promise;
  }

  async handle(method: string, path: string): Promise<unknown> {
    if (method !== 'GET') throw new Error('Vista source is read-only');
    await this.refresh();
    const request = parseVistaSourcePath(path);
    if (request?.kind === 'catalog') return this.catalog();
    if (!request) throw new Error('Unknown Vista source request');
    const id = request.subjectId;
    if (this.unsupported.has(id)) throw new Error(this.unsupported.get(id)?.reason ?? 'Unsupported competition');
    const snapshot = this.snapshots.get(id);
    if (!snapshot) throw new Error('Vista subject was not found');
    return { ...snapshot, capturedAt: Date.now() };
  }

  catalog(): VistaCatalog {
    return {
      identity: this.options.identity,
      subjects: [
        ...[...this.snapshots.values()]
          .filter((snapshot) => !this.unsupported.has(snapshot.subjectId))
          .map((snapshot) => ({
            id: snapshot.subjectId,
            label: snapshot.label,
            eventCode: snapshot.definition.eventCode,
            competition: snapshot.definition.name,
            relay: null,
            availability: 'available' as const,
            reason: null,
          })),
        ...this.unsupported.values(),
      ],
    };
  }

  private async capture(requestedIds: Set<string> | null): Promise<void> {
    const { sessions, laneIdentity, catalog } = this.options;
    const ids = requestedIds ? [...requestedIds] : catalog.listIds();
    if (requestedIds === null) {
      this.unsupported.clear();
      for (const [id, subject] of this.rejectedArchives) this.unsupported.set(id, subject);
      for (const subject of this.captureErrors.values()) this.unsupported.set(subject.id, subject);
      const competitionIds = new Set(ids);
      for (const id of this.captureErrors.keys()) {
        if (!competitionIds.has(id)) this.clearCaptureError(id);
      }
      for (const id of this.current.keys()) {
        if (!competitionIds.has(id) && !this.blockedCompetitions.has(id))
          for (const archive of this.unconfirmedArchives(id)) await this.persist(archive);
      }
    }
    const laneName = readVistaLaneAlias(laneIdentity) ?? `Lane ${laneIdentity.laneNumber() ?? 1}`;
    for (const id of ids) {
      await setImmediate();
      if (this.blockedCompetitions.has(id)) continue;
      let archives: LaneVistaArchive[] | null;
      try {
        archives = await this.captureCompetition(id, laneName);
      } catch (cause) {
        this.rejectCapture(id, cause);
        continue;
      }
      if (archives === null) continue;
      // Validation failures belong to one subject. Archive writes remain outside
      // that boundary so a failed durable replacement still rejects the refresh.
      for (const archive of archives) await this.persist(archive);
      this.clearCaptureError(id);
    }
    // Checking presence avoids reconstructing a failed competition again after
    // its error has already been isolated above.
    if (requestedIds !== null) return;
    if (!catalog.activeId()) {
      try {
        const activeSession = await sessions.findActive();
        if (activeSession) {
          const id = `session:${activeSession.id}`;
          this.unsupported.set(id, {
            id,
            label: `${laneName} · Training`,
            eventCode: activeSession.discipline.value,
            competition: null,
            relay: null,
            availability: 'unsupported',
            reason: 'Start a supported standard competition in Lane to publish its selected rule definition.',
          });
        }
      } catch (cause) {
        this.rejectCapture('session:active', cause);
      }
    }
  }

  private async captureCompetition(id: string, laneName: string): Promise<LaneVistaArchive[] | null> {
    const { competitions, catalog, sessions, timer, identity } = this.options;
    const competition = await competitions.findById(id);
    if (!competition) {
      return this.unconfirmedArchives(id);
    }
    const links = catalog.sessionLinks(id) ?? [
      { sessionId: competition.sessionId, stage: competition.currentStageIndex },
    ];
    const sessionEpochs = await Promise.all(links.map((link) => sessions.readResetEpoch(link.sessionId)));
    const resetStartIndex = sessionEpochs.reduce((last, epoch, index) => (epoch === null ? last : index), -1);
    // A reset starts a new display subject. Earlier stage sessions belong to
    // the saved subject, including their sightings during a later sighting window.
    const historyLinks = links.slice(Math.max(0, resetStartIndex));
    const resetMarkers = links
      .map((link, index) => [link.sessionId, sessionEpochs[index]] as const)
      .filter(([, epoch]) => epoch !== null)
      .sort(([left], [right]) => left.localeCompare(right));
    // Encode consumed reset boundaries in the existing generation field. New,
    // stage sessions without a reset do not change this prefix or the archive format.
    const epochPrefix = resetMarkers.length
      ? `reset:${createHash('sha256').update(canonicalJson(resetMarkers)).digest('base64url')}:`
      : null;
    const session = await sessions.findById(competition.sessionId);
    if (!session) {
      return this.unconfirmedArchives(id);
    }
    const definition = laneVistaDefinition(competition, session);
    if (!definition) {
      const subjectId = this.current.get(id)?.snapshot.subjectId ?? id;
      this.unsupported.set(subjectId, {
        id: subjectId,
        label: `${laneName} · ${competition.config.name}`,
        eventCode: 'Unsupported',
        competition: competition.config.name,
        relay: null,
        availability: 'unsupported',
        reason: 'The stored rule definition is outside the supported standard individual events.',
      });
      return [];
    }
    const previousArchive = this.current.get(id);
    const previous = previousArchive?.snapshot;
    const shootOffWindow = this.options.shootOffs.getState();
    const shootOff = shootOffWindow?.competitionId === id ? shootOffWindow : null;
    const history = [];
    let historyComplete = resetStartIndex >= 0 || historyLinks.some((link) => link.stage === 0);
    for (const link of historyLinks) {
      const linked = link.sessionId === session.id ? session : await sessions.findById(link.sessionId);
      if (linked) {
        const shotContexts = new Map<string, LaneVistaShotContext>();
        const shootOffSeries = new Map(
          (shootOff?.recordedShotIds ?? []).map((shotId) => [shotId, shootOff!.iteration - 1]),
        );
        for (const shot of previous?.participants.flatMap((participant) => participant.shots) ?? []) {
          if (shot.stage !== null && shot.series !== null)
            shotContexts.set(shot.id, { stage: shot.stage, series: shot.series });
          if (shot.mode === 'shoot-off' && shot.series !== null) shootOffSeries.set(shot.id, shot.series);
        }
        for (const [shotId, context] of this.options.readShotContexts(id, linked)) shotContexts.set(shotId, context);
        const iterations = this.options.shootOffShots.iterationsByShot(
          id,
          linked.allShots.map((shot) => shot.id),
        );
        for (const [shotId, iteration] of iterations) shootOffSeries.set(shotId, iteration - 1);
        history.push({
          session: linked,
          stage: link.stage,
          shotContexts,
          shootOffSeries,
        });
      } else historyComplete = false;
    }
    // Reject a read spanning a session/stage transition. The next refresh supplies a coherent full image.
    const current = await competitions.findById(id);
    const currentEpochs = await Promise.all(links.map((link) => sessions.readResetEpoch(link.sessionId)));
    if (
      canonicalJson(current) !== canonicalJson(competition) ||
      canonicalJson(this.options.shootOffs.getState()) !== canonicalJson(shootOffWindow) ||
      currentEpochs.some((epoch, index) => epoch !== sessionEpochs[index])
    )
      return null;
    this.unsupported.delete(previous?.subjectId ?? id);
    const shotIds = new Set(history.flatMap((entry) => entry.session.allShots.map((shot) => shot.id)));
    const sessionIds = links.map((link) => link.sessionId);
    const { reset, generation, revision, subjectId, incarnation } = nextVistaRun({
      id,
      previousArchive,
      shotIds,
      sessionIds,
      epochPrefix,
      fingerprint: definition.fingerprint,
    });
    const interruption = competition.phase === 'ACTIVE' ? this.options.interruptions.get(id) : null;
    const sampledClock = ['IDLE', 'STAGE_ENTERED', 'SERIES_ENTERED'].includes(competition.phase)
      ? null
      : timer.sample(id);
    const clock = selectVistaClock({
      shootOff,
      previous: previous?.clock ?? null,
      finished: competition.phase === 'FINISHED',
      sampledClock,
      interruption,
      revision,
      label: competition.currentStageConfig.name,
      bootId: identity.bootId,
      now: Date.now(),
    });
    // Completed subjects retain their display labels while history and scores
    // are reread. A reset creates a new subject using the current Lane settings.
    const completed = !reset && previous?.finished ? previous : null;
    const projected = projectLaneVista({
      sourceId: identity.sourceId,
      competition,
      session,
      definition,
      generation,
      revision,
      laneName:
        completed?.participants.find((participant) => participant.id === identity.sourceId)?.laneName ?? laneName,
      history,
      historyComplete,
      clock,
      interruption,
      shootOffSeries: shootOff ? shootOff.iteration - 1 : null,
    });
    const snapshot: VistaSnapshot = {
      ...projected,
      subjectId,
      label: completed?.label ?? `${projected.label} · Run ${incarnation + 1}`,
    };
    return changedVistaArchives(previousArchive, { competitionId: id, incarnation, sessionIds, snapshot }, reset);
  }

  private rejectCapture(competitionId: string, cause: unknown): void {
    const snapshot = this.current.get(competitionId)?.snapshot;
    const id = snapshot?.subjectId ?? competitionId;
    const detail = errorMessage(cause, 'Stored data could not be read');
    const subject: VistaCatalog['subjects'][number] = {
      id,
      label: snapshot?.label ?? `Vista subject ${id}`,
      eventCode: snapshot?.definition.eventCode ?? 'Unsupported',
      competition: snapshot?.definition.name ?? null,
      relay: null,
      availability: 'unsupported',
      reason: `Vista data for ${id} cannot be confirmed: ${detail}`.slice(0, 2048),
    };
    this.captureErrors.set(competitionId, subject);
    this.unsupported.set(id, subject);
  }

  private clearCaptureError(competitionId: string): void {
    const previous = this.captureErrors.get(competitionId);
    if (previous && this.unsupported.get(previous.id) === previous) this.unsupported.delete(previous.id);
    this.captureErrors.delete(competitionId);
  }

  private unconfirmedArchives(competitionId: string): LaneVistaArchive[] {
    const archive = this.current.get(competitionId);
    if (!archive) return [];
    const { snapshot } = archive;
    if (
      snapshot.clock?.state !== 'running' &&
      snapshot.participants.every(
        (participant) => participant.dataState === 'saved' && participant.clock?.state !== 'running',
      )
    )
      return [];
    const stopClock = (clock: VistaSnapshot['clock']): VistaSnapshot['clock'] =>
      clock?.state === 'running' ? { ...clock, revision: clock.revision + 1, state: 'stopped' } : clock;
    return [
      {
        ...archive,
        snapshot: {
          ...snapshot,
          revision: snapshot.revision + 1,
          clock: stopClock(snapshot.clock),
          participants: snapshot.participants.map((participant) => ({
            ...participant,
            dataState: 'saved',
            clock: stopClock(participant.clock),
          })),
        },
      },
    ];
  }

  private async persist(archive: LaneVistaArchive): Promise<void> {
    // A complete archive and its incarnation marker are one durable replacement.
    const name = `${Buffer.from(archive.snapshot.subjectId).toString('hex')}.json`;
    if (this.blockedFiles.has(name)) throw new Error('The saved Vista archive is protected for recovery');
    const file = join(this.options.directory, name);
    await replaceFile(file, JSON.stringify(archive), { mode: 0o600 });
    this.snapshots.set(archive.snapshot.subjectId, archive.snapshot);
    this.current.set(archive.competitionId, archive);
  }
}
