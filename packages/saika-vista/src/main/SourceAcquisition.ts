// SPDX-License-Identifier: Apache-2.0
import { VistaCatalogSchema, VISTA_CATALOG_PATH, vistaSnapshotPath } from '@sasakiuri/saika-protocol/Vista';
import { requestVista } from '@sasakiuri/saika-protocol/vista-node';

import { findEntry, type ScreenConfig, type SourceView } from '../shared/model';

import { AcquiredEntry } from './AcquiredEntry';
import type { DisplayState } from './DisplayState';
import { Endpoint, messageOf, type Document } from './document';

type Source = Document['sources'][number];
type PendingSubject = Promise<{ subjectId: string; error: unknown } | null>;

// Keep requests serial while allowing several histories to share the write queue's arrival window.
const MAX_PENDING_SUBJECTS = 8;

function sourceView(
  source: Pick<Source, 'id' | 'endpoint'>,
  catalog: Source['catalog'],
  state: SourceView['state'],
  error: string | null = null,
): SourceView {
  return { id: source.id, endpoint: source.endpoint, catalog, state, error };
}

/** Polls connected Lane and Director sources for the subjects that local and remote screens select. */
export class SourceAcquisition {
  private lastCatalog = new Map<string, number>();
  private views = new Map<string, SourceView>();

  constructor(
    private readonly state: DisplayState,
    /** Every screen whose selections this PC acquires: its own and its display PCs'. */
    private readonly screens: () => ScreenConfig[],
  ) {}

  /** The operator's view of each saved source; sources not yet polled are shown as connecting. */
  list(): SourceView[] {
    return this.state.document.sources.map(
      (source) => this.views.get(source.id) ?? sourceView(source, source.catalog, 'connecting'),
    );
  }

  /** The most recently received catalog of a saved source. */
  catalog(source: Source): Source['catalog'] {
    return this.views.get(source.id)?.catalog ?? source.catalog;
  }

  async connect(endpointInput: string, secret: string): Promise<void> {
    const endpoint = Endpoint.parse(endpointInput);
    const catalog = VistaCatalogSchema.parse(await requestVista(endpoint, secret, 'GET', VISTA_CATALOG_PATH));
    if (catalog.identity.kind === 'display') throw new Error('Choose a Lane or Director source');
    await this.state.transact((document) => ({
      ...document,
      sources: [
        ...document.sources.filter((source) => source.id !== catalog.identity.sourceId),
        { id: catalog.identity.sourceId, endpoint, secret, catalog },
      ],
      sourceIdentities: [
        ...document.sourceIdentities.filter((identity) => identity.sourceId !== catalog.identity.sourceId),
        catalog.identity,
      ],
    }));
    this.views.set(
      catalog.identity.sourceId,
      sourceView({ id: catalog.identity.sourceId, endpoint }, catalog, 'connected'),
    );
    this.lastCatalog.set(catalog.identity.sourceId, Date.now());
  }

  async remove(id: string): Promise<void> {
    await this.state.disconnectSource(id);
    this.views.delete(id);
    this.lastCatalog.delete(id);
  }

  async inspect(sourceId: string, subjectId: string): Promise<void> {
    const source = this.state.document.sources.find((candidate) => candidate.id === sourceId);
    if (!source) throw new Error('Source is not connected');
    if (!this.isCurrent(source)) return;
    const entry = await this.readSubject(source, subjectId);
    await this.state.updateEntry(entry, () => this.isCurrent(source));
  }

  /** Index the screens once per round, preserving the first selection order for each source. */
  selectedSubjects(only?: string): Map<string, Set<string>> {
    const bySource = new Map<string, Set<string>>();
    if (!this.state.document.sources.length) return bySource;
    for (const screen of this.screens()) {
      for (const { sourceId, subjectId } of screen.selections) {
        if (only !== undefined && sourceId !== only) continue;
        let subjects = bySource.get(sourceId);
        if (!subjects) {
          subjects = new Set();
          bySource.set(sourceId, subjects);
        }
        subjects.add(subjectId);
      }
    }
    return bySource;
  }

  /** One poll of a source: refresh its catalog every five seconds, then fetch each selected subject in turn. */
  async poll(source: Source, subjects: ReadonlySet<string> | undefined): Promise<void> {
    const isCurrent = () => this.isCurrent(source);
    if (!isCurrent()) return;
    try {
      let catalog = this.catalog(source);
      const last = this.lastCatalog.get(source.id);
      const now = Date.now();
      if (last === undefined || now < last || now - last > 5000) {
        catalog = VistaCatalogSchema.parse(
          await requestVista(source.endpoint, source.secret, 'GET', VISTA_CATALOG_PATH, undefined, source.id),
        );
        if (catalog.identity.sourceId !== source.id || catalog.identity.kind !== source.catalog.identity.kind)
          throw new Error('The source identity changed');
        if (!isCurrent()) return;
        this.lastCatalog.set(source.id, Date.now());
        // Local and remote selections may have changed while awaiting the catalog.
        subjects = this.selectedSubjects(source.id).get(source.id);
      }
      this.views.set(source.id, sourceView(source, catalog, 'connected'));
      const pending: PendingSubject[] = [];
      for (const subjectId of subjects ?? []) {
        if (!isCurrent()) break;
        try {
          const entry = await this.readSubject(source, subjectId);
          const write = this.state.updateEntry(entry, isCurrent);
          pending.push(
            write.then(
              () => null,
              (error: unknown) => ({ subjectId, error }),
            ),
          );
          if (pending.length < MAX_PENDING_SUBJECTS) continue;
        } catch (error) {
          pending.push(Promise.resolve({ subjectId, error }));
        }
        await this.finishSubjects(source, catalog, pending);
        pending.length = 0;
      }
      if (pending.length) await this.finishSubjects(source, catalog, pending);
    } catch (error) {
      if (!isCurrent()) return;
      this.views.set(source.id, sourceView(source, this.catalog(source), 'offline', messageOf(error)));
    }
  }

  private isCurrent(source: Source): boolean {
    return (
      !this.state.document.controller && !this.state.document.releasing && this.state.document.sources.includes(source)
    );
  }

  /** Settle all submitted writes, reporting failures in selection order, even on a partial batch. */
  private async finishSubjects(
    source: Source,
    catalog: Source['catalog'],
    pending: readonly PendingSubject[],
  ): Promise<void> {
    const isCurrent = () => this.isCurrent(source);
    this.state.finishSourceBatch();
    for (const failure of await Promise.all(pending)) {
      if (!failure) continue;
      if (!isCurrent()) return;
      const { subjectId, error } = failure;
      const old = findEntry(this.state.getEntries(), { sourceId: source.id, subjectId });
      if (old) {
        const write = this.state.updateEntry({ ...old, state: 'stale', error: messageOf(error) }, isCurrent);
        this.state.finishSourceBatch();
        await write;
      }
      if (!isCurrent()) return;
      this.views.set(source.id, sourceView(source, catalog, 'offline', messageOf(error)));
    }
  }

  private async readSubject(source: Source, subjectId: string): Promise<AcquiredEntry> {
    const raw = await requestVista(
      source.endpoint,
      source.secret,
      'GET',
      vistaSnapshotPath(subjectId),
      undefined,
      source.id,
    );
    return new AcquiredEntry(raw, source, subjectId);
  }
}
