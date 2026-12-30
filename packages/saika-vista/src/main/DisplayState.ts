// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';

import {
  LIVE_DATA_MAX_AGE_MS,
  type AudienceState,
  type Monitor,
  type ScreenConfig,
  type SnapshotEntry,
  type SubjectRef,
} from '../shared/model';

import { AtomicStore, type StoreWriteResult } from './AtomicStore';
import { DISPLAY_REQUEST, OwnerSchema, VISTA_DISPLAY_PATH, type DisplayOwner } from './displayRequests';
import { type Document, messageOf, snapshotKey } from './document';
import {
  restoreSnapshots,
  stageFrame,
  stageSourceEntry,
  type InvalidSnapshot,
  type StagedEntries,
} from './snapshotEntries';
import { SnapshotWriteQueue, type SnapshotWrite } from './SnapshotWriteQueue';

/** Memory follows the current file. Storage confirmation and audience rendering remain separate. */
export class DisplayState {
  private readonly transactions = new SerialQueue();
  private writeFailure: Error | null = null;
  private storageError: string | null = null;
  private frameSequence = -1;
  private readonly identify = new Map<string, { until: number; expires: number }>();
  private entries: ReadonlyMap<string, SnapshotEntry>;
  private readonly expired = new WeakSet<SnapshotEntry>();
  private readonly expiryChecks = new WeakMap<ReadonlyMap<string, SnapshotEntry>, { since: number; until: number }>();
  private readonly invalidSnapshots: InvalidSnapshot[];
  private frameErrors: InvalidSnapshot[] = [];
  private readonly writes = new SnapshotWriteQueue((batch) => this.persistEntries(batch));

  constructor(
    public document: Document,
    private readonly store: AtomicStore<Document>,
    private readonly changed: () => void,
  ) {
    const restored = restoreSnapshots(document.snapshots);
    this.entries = restored.entries;
    this.invalidSnapshots = restored.errors;
  }

  get persistenceError(): string | null {
    return this.storageError;
  }

  /** A resolved result means the file is current; callers must complete its effects even when sync is unconfirmed. */
  transact(update: (current: Document) => Document, afterReplace?: () => void): Promise<StoreWriteResult> {
    return this.transactions.run(async (): Promise<StoreWriteResult> => {
      const next = update(this.document);
      if (next === this.document && !afterReplace && !this.storageError) return { durable: true };
      let result: StoreWriteResult = { durable: true };
      if (next !== this.document || this.storageError) {
        try {
          result = await this.store.write(next);
        } catch (error) {
          this.writeFailure = error instanceof Error ? error : new Error(messageOf(error));
          throw error;
        }
        this.writeFailure = null;
        this.storageError = result.durable ? null : result.error.message;
      }
      if (
        next.controller?.id !== this.document.controller?.id ||
        next.controller?.generation !== this.document.controller?.generation
      )
        this.frameErrors = [];
      this.document = next;
      afterReplace?.();
      this.changed();
      return result;
    });
  }

  async flush(): Promise<void> {
    await this.writes.flush();
    await this.transactions.settled();
    if (this.writeFailure) throw this.writeFailure;
  }

  /** Rejects control while a release is saved or still pending elsewhere. */
  assertNotReleasing(pending = false): void {
    if (pending || this.document.releasing) throw new Error('Display control is being released');
  }

  assertOwner(owner: DisplayOwner): void {
    this.assertNotReleasing();
    const current = this.document.controller;
    if (!current || current.id !== owner.controllerId || current.generation !== owner.controllerGeneration)
      throw new Error('Display control is not registered for this controller session');
  }

  private assertSecret(secret?: string): void {
    if (secret !== undefined && secret !== this.document.secret)
      throw new Error('The display pairing authority was revoked');
  }

  async register(input: unknown, secret?: string): Promise<StoreWriteResult> {
    const owner = OwnerSchema.parse(input);
    let reset = false;
    return this.transact(
      (document) => {
        this.assertNotReleasing();
        this.assertSecret(secret);
        if (document.peers.length)
          throw new Error(
            'This PC manages other displays. Disconnect those display PCs before registering a controller.',
          );
        const current = document.controller;
        if (current && (current.id !== owner.controllerId || current.generation > owner.controllerGeneration))
          throw new Error('Another controller owns this display. Revoke control on this PC before pairing again.');
        if (current?.id === owner.controllerId && current.generation === owner.controllerGeneration) return document;
        reset = !current || current.generation !== owner.controllerGeneration;
        return { ...document, controller: { id: owner.controllerId, generation: owner.controllerGeneration } };
      },
      () => {
        if (reset) this.frameSequence = -1;
      },
    );
  }

  async apply(
    config: ScreenConfig,
    monitors: Monitor[],
    owner?: DisplayOwner,
    secret?: string,
  ): Promise<StoreWriteResult> {
    return this.transact((document) => {
      this.assertNotReleasing();
      this.assertSecret(secret);
      if (owner) this.assertOwner(owner);
      else if (document.controller)
        throw new Error('This PC is managed remotely. Revoke control before editing locally.');
      const previous = document.screens.find((screen) => screen.id === config.id);
      if (previous && config.revision <= previous.revision) {
        if (JSON.stringify(config) === JSON.stringify(previous)) return document;
        throw new Error('An older or conflicting screen configuration was rejected');
      }
      if (!monitors.some((monitor) => monitor.id === config.monitorId))
        throw new Error('The selected monitor is not connected');
      if (document.screens.some((screen) => screen.id !== config.id && screen.monitorId === config.monitorId))
        throw new Error('This monitor is already assigned to another audience screen');
      const screens = [...document.screens.filter((screen) => screen.id !== config.id), config];
      return { ...document, screens };
    });
  }

  /** Saves that `owner` releases control: no controller, releasing until the listener restarts with a new secret. */
  release(owner: DisplayOwner, secret: string): Promise<StoreWriteResult> {
    return this.transact((document) => {
      this.assertSecret(secret);
      this.assertOwner(owner);
      return { ...document, controller: null, releasing: true };
    });
  }

  async remove(screenId: string, owner?: DisplayOwner, secret?: string): Promise<StoreWriteResult> {
    return this.transact(
      (document) => {
        this.assertNotReleasing();
        this.assertSecret(secret);
        if (owner) this.assertOwner(owner);
        else if (document.controller) throw new Error('Revoke remote control before editing locally');
        return { ...document, screens: document.screens.filter((screen) => screen.id !== screenId) };
      },
      () => this.identify.delete(screenId),
    );
  }

  async receiveFrame(input: unknown, secret?: string): Promise<StoreWriteResult> {
    const frame = DISPLAY_REQUEST[VISTA_DISPLAY_PATH.frame].parse(input);
    // Peer wall clocks need not agree. Preserve source timestamps for clock
    // synchronization checks, but measure delivery freshness on this PC.
    const receivedAt = Date.now();
    let staged: StagedEntries;
    return this.transact(
      (document) => {
        this.assertSecret(secret);
        this.assertOwner(frame);
        if (frame.sequence <= this.frameSequence) throw new Error('An older display frame was rejected');
        // A frame updates shared subjects across every screen. Each applied revision must be named once.
        const revisions = new Map(frame.configs.map(({ id, revision }) => [id, revision]));
        if (
          revisions.size !== frame.configs.length ||
          revisions.size !== document.screens.length ||
          document.screens.some((screen) => revisions.get(screen.id) !== screen.revision)
        )
          throw new Error('The display frame does not match the applied configuration');
        staged = stageFrame(this.entries, document.screens, frame.entries, receivedAt);
        const updated = this.withEntries(document, staged.entries);
        // An empty frame only advances the in-memory sequence if every retained
        // entry is already saved. A failed save still needs a real retry.
        if (
          !frame.entries.length &&
          !this.writeFailure &&
          updated.snapshots.length === document.snapshots.length &&
          updated.snapshots.every((entry, index) => entry === document.snapshots[index])
        )
          return document;
        return updated;
      },
      () => {
        // Keep the cache and frame sequence consistent with the replaced file, even if its sync failed.
        this.frameSequence = frame.sequence;
        this.entries = staged.entries;
        this.frameErrors = staged.errors;
      },
    );
  }

  /** Remove the connection and retire all its cached subjects in the same file replacement. */
  disconnectSource(id: string): Promise<StoreWriteResult> {
    const disconnected = new Set<string>();
    let next: Map<string, SnapshotEntry>;
    return this.transact(
      (document) => {
        const updated = { ...document, sources: document.sources.filter((source) => source.id !== id) };
        next = new Map(this.entries);
        let dirty = false;
        for (const entry of this.getEntries()) {
          if (entry.snapshot.sourceId !== id) continue;
          const key = snapshotKey(entry.snapshot);
          disconnected.add(key);
          dirty ||= entry.state !== 'saved';
          next.set(key, { ...entry, state: 'saved', error: 'The source was disconnected by the operator' });
        }
        return dirty ? this.withEntries(updated, next) : updated;
      },
      () => this.acceptEntries(next, disconnected),
    );
  }

  updateEntry(entry: SnapshotEntry, isCurrent: () => boolean = () => true): Promise<StoreWriteResult> {
    return this.writes.enqueue(entry, isCurrent);
  }

  /** Once the only polling source is waiting for its writes, no other poll can fill this batch. */
  finishSourceBatch(): void {
    if (this.document.sources.length === 1) void this.writes.flush();
  }

  /** Coalesce simultaneous lane arrivals into one durable write without coupling validation failures. */
  private async persistEntries(batch: readonly SnapshotWrite[]): Promise<void> {
    const accepted: SnapshotWrite[] = [];
    const acceptedKeys = new Set<string>();
    let next: Map<string, SnapshotEntry>;
    const result = await this.transact(
      (document) => {
        next = new Map(this.entries);
        let dirty = false;
        for (const [index, update] of batch.entries()) {
          if (!update.isCurrent()) {
            update.resolve({ durable: true });
            continue;
          }
          const outcome = stageSourceEntry(next, update.entry, index);
          if (!outcome.accepted) {
            update.reject(outcome.error);
            continue;
          }
          dirty ||= outcome.changed;
          acceptedKeys.add(outcome.key);
          accepted.push(update);
        }
        return dirty ? this.withEntries(document, next) : document;
      },
      () => this.acceptEntries(next, acceptedKeys),
    );
    for (const update of accepted) update.resolve(result);
  }

  private acceptEntries(next: Map<string, SnapshotEntry>, acceptedKeys: ReadonlySet<string>): void {
    this.entries = next;
    this.frameErrors = this.frameErrors.filter((failure) => failure.key === null || !acceptedKeys.has(failure.key));
  }

  /** Keep malformed originals, and retain conflicting valid copies until their subject is replaced. */
  private withEntries(document: Document, entries: Map<string, SnapshotEntry>): Document {
    const retained = this.invalidSnapshots.flatMap((failure) => {
      if ('raw' in failure) return [failure.raw];
      return entries.has(failure.key) ? [] : failure.conflicts;
    });
    return { ...document, snapshots: [...entries.values(), ...retained] };
  }

  getEntries(selected?: ReadonlySet<string>): SnapshotEntry[] {
    const now = Date.now();
    if (selected?.size === 1) {
      this.checkExpiry(now);
      const match = this.entries.get(selected.values().next().value!);
      return match ? [this.visibleEntry(match)] : [];
    }
    const entries: SnapshotEntry[] = [];
    if (!selected) {
      for (const entry of this.entries.values()) {
        this.markExpired(entry, now);
        entries.push(this.visibleEntry(entry));
      }
    } else {
      for (const [key, entry] of this.entries) {
        this.markExpired(entry, now);
        if (selected.has(key)) entries.push(this.visibleEntry(entry));
      }
    }
    return entries;
  }

  // Updates replace the map, even for a new receipt of the same revision.
  // Share the scan across screens until a receipt can expire or the clock
  // moves before the scan. Unselected entries must also expire permanently.
  private checkExpiry(now: number): void {
    const checked = this.expiryChecks.get(this.entries);
    if (checked && checked.since <= now && now <= checked.until) return;
    let until = Infinity;
    for (const entry of this.entries.values()) {
      this.markExpired(entry, now);
      if (entry.state === 'live' && !this.expired.has(entry))
        until = Math.min(until, entry.receivedAt + LIVE_DATA_MAX_AGE_MS);
    }
    this.expiryChecks.set(this.entries, { since: now, until });
  }

  private markExpired(entry: SnapshotEntry, now: number): void {
    if (entry.state === 'live' && (now < entry.receivedAt || now - entry.receivedAt > LIVE_DATA_MAX_AGE_MS))
      this.expired.add(entry);
  }

  private visibleEntry(entry: SnapshotEntry): SnapshotEntry {
    return entry.state === 'live' && this.expired.has(entry)
      ? { ...entry, state: 'stale', error: 'Updates have stopped' }
      : entry;
  }

  snapshotErrors(selections?: SubjectRef[]): string | null {
    if (!this.invalidSnapshots.length && !this.frameErrors.length) return null;
    const keys = selections && new Set(selections.map(snapshotKey));
    // Retain damaged/unsupported originals even after a validated version recovers
    // the subject. Unidentifiable values stay visible for operator diagnosis.
    const unresolved = this.invalidSnapshots.filter((failure) => !failure.key || !this.entries.has(failure.key));
    return (
      [...unresolved, ...this.frameErrors]
        .filter((failure) => !keys || failure.key === null || keys.has(failure.key))
        .map((failure) => failure.error)
        .join(' ') || null
    );
  }

  /** Shows the identification overlay of a screen for ten seconds and returns that screen. */
  identifyScreen(screenId: string): ScreenConfig {
    const config = this.document.screens.find((screen) => screen.id === screenId);
    if (!config) throw new Error('Screen not found');
    const duration = 10_000;
    this.identify.set(screenId, { until: Date.now() + duration, expires: performance.now() + duration });
    this.changed();
    return config;
  }

  /** When the identification overlay of a screen ends, or 0 when it was not requested. */
  identifyUntil(screenId: string): number {
    const overlay = this.identify.get(screenId);
    if (!overlay) return 0;
    // A wall-clock correction must not extend the overlay or bring it back.
    if (Date.now() >= overlay.until || performance.now() >= overlay.expires) {
      this.identify.delete(screenId);
      return 0;
    }
    return overlay.until;
  }

  audience(screenId: string): AudienceState {
    const config = this.document.screens.find((screen) => screen.id === screenId);
    if (!config) throw new Error('Screen not configured');
    const selected = new Set(config.selections.map(snapshotKey));
    const entries = this.getEntries(selected);
    return {
      config,
      entries,
      identifyUntil: this.identifyUntil(screenId),
    };
  }
}
