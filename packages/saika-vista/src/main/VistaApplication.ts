// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import { VISTA_PROTOCOL_VERSION, type VistaIdentity, type VistaNode } from '@sasakiuri/saika-protocol/Vista';
import { discoverVistaNodes } from '@sasakiuri/saika-protocol/vista-node';

import { sameSubject, type AppState, type Command, type NodeState, type ScreenConfig } from '../shared/model';

import { AtomicStore } from './AtomicStore';
import type { DesktopPort } from './DesktopPort';
import { DisplayServer } from './DisplayServer';
import { DisplayState } from './DisplayState';
import { DocumentSchema, messageOf, newDocument, withoutController } from './document';
import { LocalScreens } from './LocalScreens';
import { PeerController } from './PeerController';
import { assertSelectable, resumableSubjects, resumesWithoutLocalData, selectsAny } from './selectionPolicy';
import { SourceAcquisition } from './SourceAcquisition';

/** Composition of source acquisition, durable display state and authenticated peer control. */
export class VistaApplication {
  readonly identity: VistaIdentity;
  readonly state: DisplayState;
  private readonly sources: SourceAcquisition;
  private readonly peers: PeerController;
  private readonly display: DisplayServer;
  private readonly screens: LocalScreens;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private stopped = false;
  /** Why polls and the last poll round failed unexpectedly, by poll or `round`, until each succeeds or ends. */
  private readonly pollErrors = new Map<string, string>();
  private loginStartError: string | null = null;
  private readonly commands = new SerialQueue();
  private readonly activePolls = new Map<string, Promise<void>>();
  /** The renderer-visible state that the operator and audience windows were last asked to refetch. */
  private notified: string | null = null;

  private constructor(
    state: DisplayState,
    private readonly desktop: DesktopPort,
  ) {
    this.state = state;
    this.identity = {
      protocolVersion: VISTA_PROTOCOL_VERSION,
      sourceId: state.document.id,
      bootId: randomUUID(),
      kind: 'display',
      name: state.document.name,
    };
    this.peers = new PeerController(state, this.identity.sourceId);
    this.sources = new SourceAcquisition(state, () => [...this.state.document.screens, ...this.peers.screens()]);
    this.screens = new LocalScreens(state, desktop);
    this.display = new DisplayServer(this.identity, state, this.screens, {
      node: () => this.node(),
      releaseFailed: () => this.notifyIfChanged(),
    });
  }

  static async start(directory: string, desktop: DesktopPort): Promise<VistaApplication> {
    const store = new AtomicStore(join(directory, 'vista.json'), DocumentSchema);
    const document = await store.read(newDocument);
    // Changes before the application exists have no renderer to notify.
    let changed = (): void => undefined;
    const state = new DisplayState(document, store, () => changed());
    await state.transact((current) => ({
      ...(current.releasing ? withoutController(current) : current),
      generation: current.generation + 1,
    }));
    const application = new VistaApplication(state, desktop);
    changed = () => application.notifyIfChanged();
    await application.display.listen();
    application.screens.restore();
    if (state.document.loginStart) {
      try {
        await desktop.loginStart(true);
      } catch (error) {
        application.loginStartError = `Could not restore login startup: ${messageOf(error)}. Retry the setting in Display PCs on this PC.`;
      }
    }
    application.timer = setTimeout(() => void application.tick(), 0);
    return application;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await this.display.stop();
    await Promise.allSettled(this.activePolls.values());
    await this.commands.settled();
    await this.state.flush();
  }

  node(): NodeState {
    const monitors = this.desktop.monitors();
    const entries = this.state.getEntries();
    return {
      identity: this.identity,
      monitors,
      controllerId: this.state.document.controller?.id ?? null,
      persistenceError: this.state.persistenceError,
      resumableSubjects: resumableSubjects(entries),
      screens: this.state.document.screens.map((config) => {
        const renderer = this.desktop.status(config.id);
        const available = monitors.some((monitor) => monitor.id === config.monitorId);
        return {
          config,
          appliedRevision: this.state.persistenceError ? null : config.revision,
          renderedRevision: renderer.revision,
          renderAlive: renderer.alive,
          monitorAvailable: available,
          error: available
            ? (entries.find(
                (entry) => entry.error && config.selections.some((selection) => sameSubject(selection, entry.snapshot)),
              )?.error ??
              this.state.persistenceError ??
              this.state.snapshotErrors(config.selections))
            : 'The saved monitor is disconnected',
        };
      }),
    };
  }

  view(): AppState {
    const failures = new Set([...this.screens.startupErrors(), ...this.pollErrors.values()]);
    return {
      local: this.node(),
      endpoints: this.display.endpoints,
      pairingSecret: this.state.document.secret,
      sources: this.sources.list(),
      peers: this.peers.list(),
      snapshots: this.state.getEntries(),
      error:
        [
          this.display.error,
          this.loginStartError,
          ...failures,
          this.state.persistenceError,
          this.state.snapshotErrors(),
        ]
          .filter(Boolean)
          .join(' ') || null,
      loginStart: this.state.document.loginStart,
    };
  }

  discover(): Promise<VistaNode[]> {
    return discoverVistaNodes();
  }

  command(command: Command): Promise<void> {
    return this.commands.run(async () => {
      const remoteWarning = await this.execute(command);
      const warning = [this.state.persistenceError, remoteWarning].filter(Boolean).join(' ');
      if (warning)
        throw new Error(
          command.type === 'setLoginStart'
            ? `Login startup is now ${command.enabled ? 'enabled' : 'disabled'}. ${warning}. Retry saving this setting.`
            : `The change took effect, but durable storage was not confirmed. ${warning}`,
        );
    });
  }

  private async execute(command: Command): Promise<string | null> {
    let remoteWarning: string | null = null;
    switch (command.type) {
      case 'inspectSubject':
        await this.sources.inspect(command.sourceId, command.subjectId);
        break;
      case 'connectSource':
        await this.sources.connect(command.endpoint, command.secret);
        break;
      case 'removeSource':
        await this.sources.remove(command.id);
        break;
      case 'connectPeer':
        remoteWarning = await this.peers.connect(command.endpoint, command.secret);
        break;
      case 'removePeer':
        remoteWarning = await this.peers.remove(command.id);
        break;
      case 'apply': {
        if (command.nodeId !== this.identity.sourceId) this.peers.assertControllerRole();
        await this.validateSelection(command.config, command.nodeId);
        if (command.nodeId === this.identity.sourceId) await this.screens.apply(command.config);
        else remoteWarning = await this.peers.apply(command.nodeId, command.config);
        break;
      }
      case 'identify': {
        if (command.nodeId === this.identity.sourceId) this.screens.identify(command.screenId);
        else remoteWarning = await this.peers.identify(command.nodeId, command.screenId);
        break;
      }
      case 'openScreen':
        this.screens.open(command.screenId);
        break;
      case 'closeScreen':
        this.desktop.close(command.screenId);
        break;
      case 'removeScreen': {
        if (command.nodeId === this.identity.sourceId) await this.screens.remove(command.screenId);
        else remoteWarning = await this.peers.removeScreen(command.nodeId, command.screenId);
        break;
      }
      case 'revokeController':
        await this.display.revoke();
        break;
      case 'setLoginStart':
        await this.setLoginStart(command.enabled);
        break;
    }
    this.notifyIfChanged();
    return remoteWarning;
  }

  /** Keep the OS login setting and the saved preference together if persistence fails. */
  private async setLoginStart(enabled: boolean): Promise<void> {
    const previous = this.state.document.loginStart;
    await this.desktop.loginStart(enabled);
    this.loginStartError = null;
    try {
      await this.state.transact((document) => ({ ...document, loginStart: enabled }));
    } catch (error) {
      try {
        await this.desktop.loginStart(previous);
      } catch (restoreError) {
        throw new Error(
          `Could not save login startup: ${messageOf(error)}. Could not restore the previous operating system setting: ${messageOf(restoreError)}. Check login startup in your system settings.`,
          { cause: error },
        );
      }
      throw new Error(`Could not save login startup: ${messageOf(error)}. The previous setting was restored.`, {
        cause: error,
      });
    }
  }

  private async validateSelection(config: ScreenConfig, nodeId: string): Promise<void> {
    const local = nodeId === this.identity.sourceId;
    const screens = local ? this.state.document.screens : this.peers.peer(nodeId).desired;
    const previous = screens.find((screen) => screen.id === config.id);
    const entries = this.state.getEntries();
    assertSelectable(config, {
      previous,
      sources: this.state.document.sources.map((source) => ({ id: source.id, catalog: this.sources.catalog(source) })),
      sourceIdentities: this.state.document.sourceIdentities,
      entries,
    });
    if (!resumesWithoutLocalData(config, previous, entries)) return;
    // A replacement controller may have no source cache while the display retains its finished results.
    const remote = local ? null : await this.peers.fetchNode(nodeId);
    if (!selectsAny(config.selections, remote?.resumableSubjects ?? []))
      throw new Error('The selected display has no current data or saved finished result. Standby was retained.');
  }

  /**
   * Tracks the state read by the operator and audience windows. Each screen's audience() reads a subset
   * of the entries returned by view().
   * DisplayState replaces an entry's snapshot only at a higher revision or with the same content, so the revision
   * stands for the content. The renderers judge freshness against their own clock from receivedAt, so a poll that
   * only refreshes an unchanged entry's freshness notifies once that time reaches a new second, not on every poll.
   */
  private renderSignature(): string {
    const view = this.view();
    return JSON.stringify({
      ...view,
      snapshots: view.snapshots.map(({ snapshot, state, error, receivedAt }) => [
        Math.floor(receivedAt / 1000),
        snapshot.sourceId,
        snapshot.subjectId,
        snapshot.generation,
        snapshot.revision,
        state,
        error,
      ]),
      identifyUntil: this.state.document.screens.map((config) => this.state.identifyUntil(config.id)),
    });
  }

  private notifyIfChanged(): void {
    try {
      const signature = this.renderSignature();
      if (signature === this.notified) return;
      this.desktop.changed();
      this.notified = signature;
    } catch (error) {
      // A renderer notification cannot undo a committed preference. Retry on the next poll.
      this.pollErrors.set('round', messageOf(error));
    }
  }

  /** Starts one poll per source and display PC unless its previous poll is still running; repeats every 200 ms. */
  private async tick(): Promise<void> {
    if (this.stopped) return;
    try {
      const tasks = [
        ...this.state.document.sources.map((source) => ({
          key: `source:${source.id}`,
          run: () => this.sources.poll(source),
        })),
        ...this.state.document.peers.map((peer) => ({ key: `peer:${peer.id}`, run: () => this.peers.sync(peer.id) })),
      ];
      // Failures of the previous round and of removed sources and display PCs no longer apply.
      for (const key of this.pollErrors.keys())
        if (!tasks.some((task) => task.key === key)) this.pollErrors.delete(key);
      for (const task of tasks) {
        if (this.activePolls.has(task.key)) continue;
        const pending = task
          .run()
          .then(
            () => {
              this.pollErrors.delete(task.key);
            },
            (error) => {
              this.pollErrors.set(task.key, messageOf(error));
            },
          )
          .finally(() => {
            this.activePolls.delete(task.key);
          });
        this.activePolls.set(task.key, pending);
      }
      this.notifyIfChanged();
    } catch (error) {
      // A failed round is reported to the operator and must not end polling.
      this.pollErrors.set('round', messageOf(error));
    } finally {
      if (!this.stopped) this.timer = setTimeout(() => void this.tick(), 200);
    }
  }
}
