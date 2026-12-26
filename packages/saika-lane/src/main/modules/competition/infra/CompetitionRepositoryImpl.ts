// SPDX-License-Identifier: Apache-2.0
import {
  fromCompetitionRecord,
  toCompetitionRecord,
  type CompetitionRecord,
} from '@/main/modules/competition/domain/CompetitionRecord';
import type { CompetitionState } from '@/main/modules/competition/domain/CompetitionState';
import type {
  CompetitionSessionLink,
  ICompetitionCatalog,
  ICompetitionRepository,
} from '@/main/modules/competition/domain/ICompetitionRepository';
import { withRepositoryErrorHandling } from '@/main/shared-infra/errors/withRepositoryErrorHandling';
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';

/**
 * CompetitionRepositoryImpl
 *
 * Persistence implementation for CompetitionState.
 * Uses electron-store (LocalStorageAdapter).
 */
export class CompetitionRepositoryImpl implements ICompetitionRepository, ICompetitionCatalog {
  private static readonly STORAGE_PREFIX = 'competition:';
  private static readonly ACTIVE_KEY = 'competition:active';

  constructor(private readonly storage: ILocalStorage) {
    Object.freeze(this);
  }

  async save(state: CompetitionState): Promise<void> {
    return withRepositoryErrorHandling(
      async () => {
        const key = this.getStorageKey(state.id);
        const data = toCompetitionRecord(state);
        // Preserve the stage-session association before replacement so a read-only
        // spectator can reconstruct sightings and match shots after a restart.
        const historyKey = this.getSessionLinksKey(state.id);
        const previous = this.storage.get<CompetitionRecord>(key);
        const newRun =
          previous && previous.sessionId !== state.sessionId && state.currentStageIndex <= previous.currentStageIndex;
        // Seed an untracked run before a stage transition replaces its only
        // persisted session reference. A new run must not inherit that history.
        const links = newRun
          ? []
          : (this.storage.get<CompetitionSessionLink[]>(historyKey) ??
            (previous ? [{ sessionId: previous.sessionId, stage: previous.currentStageIndex }] : []));
        const nextLinks = links.some((link) => link.sessionId === state.sessionId)
          ? links
          : [...links, { sessionId: state.sessionId, stage: state.currentStageIndex }];

        if (state.phase !== 'FINISHED') {
          this.storage.setMany({
            [key]: data,
            [historyKey]: nextLinks,
            [CompetitionRepositoryImpl.ACTIVE_KEY]: state.id,
          });
        } else {
          this.storage.setMany({ [key]: data, [historyKey]: nextLinks });
          if (this.storage.get<string>(CompetitionRepositoryImpl.ACTIVE_KEY) === state.id) {
            this.storage.delete(CompetitionRepositoryImpl.ACTIVE_KEY);
          }
        }
      },
      'REPOSITORY_ERROR',
      { competitionId: state.id, operation: 'save' },
    );
  }

  async findById(id: string): Promise<CompetitionState | null> {
    return withRepositoryErrorHandling(
      async () => {
        const key = this.getStorageKey(id);
        const raw = this.storage.get<CompetitionRecord>(key);
        if (!raw) return null;
        return fromCompetitionRecord(raw);
      },
      'REPOSITORY_ERROR',
      { competitionId: id, operation: 'findById' },
    );
  }

  async findBySessionId(sessionId: string): Promise<CompetitionState | null> {
    return withRepositoryErrorHandling(
      async () => {
        const allData = this.storage.getAll();
        for (const [key, value] of Object.entries(allData)) {
          if (
            key.startsWith(CompetitionRepositoryImpl.STORAGE_PREFIX) &&
            key !== CompetitionRepositoryImpl.ACTIVE_KEY
          ) {
            const data = value as CompetitionRecord;
            if (data.sessionId === sessionId) {
              return fromCompetitionRecord(data);
            }
          }
        }
        return null;
      },
      'REPOSITORY_ERROR',
      { sessionId, operation: 'findBySessionId' },
    );
  }

  async findActive(): Promise<CompetitionState | null> {
    return withRepositoryErrorHandling(
      async () => {
        const activeId = this.storage.get<string>(CompetitionRepositoryImpl.ACTIVE_KEY);
        if (!activeId) return null;
        const state = await this.findById(activeId);
        if (!state) throw new Error(`The active competition ${activeId} is missing`);
        return state;
      },
      'REPOSITORY_ERROR',
      { operation: 'findActive' },
    );
  }

  listIds(): string[] {
    return Object.keys(this.storage.getAll())
      .filter(
        (key) =>
          key.startsWith(CompetitionRepositoryImpl.STORAGE_PREFIX) && key !== CompetitionRepositoryImpl.ACTIVE_KEY,
      )
      .map((key) => key.slice(CompetitionRepositoryImpl.STORAGE_PREFIX.length));
  }

  activeId(): string | null {
    const activeId = this.storage.get<string>(CompetitionRepositoryImpl.ACTIVE_KEY);
    return activeId && this.storage.get(this.getStorageKey(activeId)) ? activeId : null;
  }

  sessionLinks(id: string): CompetitionSessionLink[] | null {
    return this.storage.get<CompetitionSessionLink[]>(this.getSessionLinksKey(id)) ?? null;
  }

  async clearActivePointer(): Promise<void> {
    this.storage.delete(CompetitionRepositoryImpl.ACTIVE_KEY);
  }

  async delete(id: string): Promise<void> {
    return withRepositoryErrorHandling(
      async () => {
        const key = this.getStorageKey(id);
        this.storage.delete(key);

        const activeId = this.storage.get<string>(CompetitionRepositoryImpl.ACTIVE_KEY);
        if (activeId === id) {
          this.storage.delete(CompetitionRepositoryImpl.ACTIVE_KEY);
        }
      },
      'REPOSITORY_ERROR',
      { competitionId: id, operation: 'delete' },
    );
  }

  private getStorageKey(id: string): string {
    return `${CompetitionRepositoryImpl.STORAGE_PREFIX}${id}`;
  }

  /** Written beside each competition record for the Vista source; the key predates the catalog methods. */
  private getSessionLinksKey(id: string): string {
    return `vista-session-links:${id}`;
  }
}
