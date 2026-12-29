// SPDX-License-Identifier: Apache-2.0
import { setImmediate } from 'node:timers/promises';

import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import { parseVistaSourcePath, type VistaCatalog } from '@sasakiuri/saika-protocol/Vista';

import type { ICompetitionRepository } from '@/main/modules/competition/domain/ICompetitionRepository';
import type { ISessionRepository } from '@/main/modules/session/domain/ISessionRepository';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import { errorMessage } from '@/shared/errors/errorMessage';

import { captureLaneCompetition, type LaneVistaInputs } from '../application/captureLaneCompetition';
import { unconfirmedVistaArchives, type LaneVistaArchive } from '../application/LaneVistaArchive';
import { LaneVistaCatalog, unreadableArchive } from '../application/LaneVistaCatalog';
import { readVistaLaneAlias } from '../application/readVistaLaneAlias';

import { LaneVistaArchiveStore } from './LaneVistaArchiveStore';

interface LaneVistaSourceOptions extends LaneVistaInputs {
  directory: string;
  laneIdentity: Pick<LaneIdentity, 'laneAlias' | 'laneNumber'>;
  competitions: ICompetitionRepository;
  sessions: ISessionRepository;
}

/** A durable read model. This class has no competition command or target connection dependency. */
export class LaneVistaSource {
  private readonly archives: LaneVistaArchiveStore;
  private readonly subjects: LaneVistaCatalog;
  private readonly refreshes = new SerialQueue();
  private pendingRefresh: { ids: Set<string> | null; promise: Promise<void> } | null = null;
  private refreshError: string | null = null;
  private disposed = false;

  constructor(private readonly options: LaneVistaSourceOptions) {
    this.archives = new LaneVistaArchiveStore(options.directory, options.identity.sourceId);
    this.subjects = new LaneVistaCatalog(this.archives.unavailableSubjects);
  }

  getError(): string | null {
    const archiveError = this.archives.hasUnreadableFiles ? unreadableArchive : null;
    return this.refreshError ?? archiveError ?? this.subjects.captureError;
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
    this.subjects.assertAvailable(id);
    const snapshot = this.archives.bySubject.get(id);
    if (!snapshot) throw new Error('Vista subject was not found');
    return { ...snapshot, capturedAt: Date.now() };
  }

  catalog(): VistaCatalog {
    // Vista initially selects the first available subject. Run numbers restart
    // for each competition, and a reset gives the active run a new subject ID.
    const activeId = this.options.catalog.activeId();
    const active = activeId ? this.archives.byCompetition.get(activeId)?.snapshot : undefined;
    const subjects = this.subjects.list(this.archives.bySubject.values(), active);
    return { identity: this.options.identity, subjects };
  }

  private async capture(requestedIds: Set<string> | null): Promise<void> {
    const { laneIdentity, catalog } = this.options;
    const ids = requestedIds ? [...requestedIds] : catalog.listIds();
    if (requestedIds === null) {
      const competitionIds = new Set(ids);
      this.subjects.beginFullRefresh(competitionIds);
      for (const id of this.archives.byCompetition.keys()) {
        if (competitionIds.has(id) || this.archives.isBlocked(id)) continue;
        const updates = unconfirmedVistaArchives(this.archives.byCompetition.get(id));
        for (const archive of updates) await this.archives.persist(archive);
      }
    }
    const laneName = readVistaLaneAlias(laneIdentity) ?? `Lane ${laneIdentity.laneNumber() ?? 1}`;
    for (const id of ids) {
      await setImmediate();
      if (this.archives.isBlocked(id)) continue;
      let archives: LaneVistaArchive[] | null;
      try {
        archives = await captureLaneCompetition(this.options, {
          id,
          laneName,
          archives: this.archives.byCompetition,
          subjects: this.subjects,
        });
      } catch (cause) {
        this.rejectCapture(id, cause);
        continue;
      }
      if (archives === null) continue;
      // Validation failures belong to one subject. Archive writes remain outside
      // that boundary so a failed durable replacement still rejects the refresh.
      for (const archive of archives) await this.archives.persist(archive);
      this.subjects.clearCaptureError(id);
    }
    // Targeted refreshes must not read or replace training session status.
    // Check only the active ID so we never retry a failed competition read here.
    if (requestedIds === null && !catalog.activeId()) return this.captureTraining(laneName);
  }

  private async captureTraining(laneName: string): Promise<void> {
    try {
      const activeSession = await this.options.sessions.findActive();
      if (!activeSession) return;
      this.subjects.showTraining(activeSession.id, laneName, activeSession.discipline.value);
    } catch (cause) {
      this.rejectCapture('session:active', cause);
    }
  }

  private rejectCapture(competitionId: string, cause: unknown): void {
    this.subjects.rejectCapture(competitionId, this.archives.byCompetition.get(competitionId)?.snapshot, cause);
  }
}
