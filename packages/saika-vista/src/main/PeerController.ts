// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import { requestVista } from '@sasakiuri/saika-protocol/vista-node';

import { NodeStateSchema, type NodeState, type PeerView, type ScreenConfig } from '../shared/model';

import { VISTA_DISPLAY_PATH, type DisplayOwner, type DisplayPostPath, type DisplayRequest } from './displayRequests';
import type { DisplayState } from './DisplayState';
import { Endpoint, messageOf, snapshotKey, type Document } from './document';
import { peerView, screenConflict } from './peerView';

type Peer = Document['peers'][number];

/**
 * Controls paired display PCs. Every request to one display PC that changes or relies on its
 * screens runs in that PC's queue, so a late response cannot undo a newer change.
 */
export class PeerController {
  private sequence = 0;
  private views = new Map<string, PeerView>();
  private screenErrors = new Map<string, Map<string, string>>();
  private signatures = new Map<string, string>();
  private frameAt = new Map<string, number>();
  private readonly queues = new Map<string, SerialQueue>();

  constructor(
    private readonly state: DisplayState,
    private readonly localId: string,
  ) {}

  /** A saved display PC, which stays listed until it confirms the release. */
  peer(id: string): Peer {
    const peer = this.state.document.peers.find((candidate) => candidate.id === id);
    if (!peer) throw new Error('Display PC is not paired');
    return peer;
  }

  assertControllerRole(document = this.state.document): void {
    if (document.controller || document.releasing)
      throw new Error('This PC is managed remotely. Revoke control before managing other display PCs.');
  }

  /** The requested screens of each display PC together with the screens it last reported. */
  screens(): ScreenConfig[] {
    return this.state.document.peers.flatMap((peer) => [
      ...peer.desired,
      ...(this.views.get(peer.id)?.node?.screens.map(({ config }) => config) ?? []),
    ]);
  }

  /** The operator's view of each display PC: requested settings merged with its last confirmed state. */
  list(): PeerView[] {
    return this.state.document.peers.map((peer) =>
      peerView(peer, this.views.get(peer.id), this.screenErrors.get(peer.id)),
    );
  }

  /** Pairs a display PC and returns its storage warning. */
  async connect(endpointInput: string, secret: string): Promise<string | null> {
    this.assertControllerRole();
    const endpoint = Endpoint.parse(endpointInput);
    const node = await this.request({ endpoint, secret }, 'GET', VISTA_DISPLAY_PATH.state);
    if (node.identity.kind !== 'display' || node.identity.sourceId === this.localId)
      throw new Error('Choose another Vista display PC');
    // Pairing and delivery both replace the confirmed view for this display PC.
    return this.queueFor(node.identity.sourceId).run(async () => {
      this.assertControllerRole();
      const registered = await this.request(
        { endpoint, secret, id: node.identity.sourceId },
        'POST',
        VISTA_DISPLAY_PATH.register,
        this.owner(),
      );
      try {
        await this.state.transact((document) => {
          this.assertControllerRole(document);
          return {
            ...document,
            peers: [
              ...document.peers.filter((peer) => peer.id !== node.identity.sourceId),
              {
                id: node.identity.sourceId,
                endpoint,
                secret,
                desired:
                  document.peers.find((peer) => peer.id === node.identity.sourceId && peer.secret === secret)
                    ?.desired ?? registered.screens.map((screen) => screen.config),
              },
            ],
          };
        });
      } catch (error) {
        if (!this.state.document.peers.some((peer) => peer.id === node.identity.sourceId))
          throw new Error(
            `${messageOf(error)} The display PC registered control, but pairing was not saved here. Revoke remote control on that display PC before retrying.`,
            { cause: error },
          );
        throw error;
      }
      this.views.set(node.identity.sourceId, {
        id: node.identity.sourceId,
        endpoint,
        node: registered,
        error: null,
      });
      return registered.persistenceError;
    });
  }

  /** Releases a display PC and returns its storage warning. */
  async remove(id: string): Promise<string | null> {
    this.peer(id);
    const queue = this.queueFor(id);
    const persistenceError = await queue.run(async () => {
      const peer = this.peer(id);
      // A disconnected peer remains listed until revocation reaches the actual device.
      const released = await this.request(peer, 'POST', VISTA_DISPLAY_PATH.release, this.owner());
      await this.state.transact((document) => ({
        ...document,
        peers: document.peers.filter((saved) => saved.id !== peer.id),
      }));
      this.views.delete(peer.id);
      this.screenErrors.delete(peer.id);
      this.signatures.delete(peer.id);
      this.frameAt.delete(peer.id);
      return released.persistenceError;
    });
    // Prune the idle queue after all work enqueued on it has settled, if this peer is still unpaired.
    void queue.settled().then(() => {
      if (this.queues.get(id) === queue && !this.state.document.peers.some((saved) => saved.id === id)) {
        this.queues.delete(id);
      }
    });
    return persistenceError;
  }

  /** Saves a screen for a display PC, delivers it and returns its storage warning. */
  async apply(id: string, config: ScreenConfig): Promise<string | null> {
    const peer = this.peer(id);
    const previous = peer.desired.find((screen) => screen.id === config.id);
    if (previous && config.revision <= previous.revision)
      throw new Error('Refresh the screen editor before applying a new revision');
    await this.state.transact((document) => ({
      ...document,
      peers: document.peers.map((saved) =>
        saved.id !== peer.id
          ? saved
          : {
              ...saved,
              desired: [...saved.desired.filter((screen) => screen.id !== config.id), config],
            },
      ),
    }));
    await this.sync(peer.id);
    const error = this.views.get(peer.id)?.error ?? this.screenErrors.get(peer.id)?.get(config.id);
    if (error) throw new Error(error);
    return this.views.get(peer.id)?.node?.persistenceError ?? null;
  }

  /** Shows the identification overlay on a display PC's screen and returns its storage warning. */
  async identify(id: string, screenId: string): Promise<string | null> {
    this.assertControllerRole();
    const peer = this.peer(id);
    const identified = await this.request(peer, 'POST', VISTA_DISPLAY_PATH.identify, { ...this.owner(), screenId });
    return identified.persistenceError;
  }

  /** Removes a screen from a display PC and returns its storage warning. */
  async removeScreen(id: string, screenId: string): Promise<string | null> {
    this.assertControllerRole();
    return this.queueFor(id).run(async () => {
      const peer = this.peer(id);
      const removed = await this.request(peer, 'POST', VISTA_DISPLAY_PATH.remove, { ...this.owner(), screenId });
      await this.state.transact((document) => ({
        ...document,
        peers: document.peers.map((saved) =>
          saved.id !== peer.id
            ? saved
            : { ...saved, desired: saved.desired.filter((screen) => screen.id !== screenId) },
        ),
      }));
      return removed.persistenceError;
    });
  }

  /** The current state reported by a display PC. */
  async fetchNode(id: string): Promise<NodeState> {
    return this.request(this.peer(id), 'GET', VISTA_DISPLAY_PATH.state);
  }

  /** Queues delivery of the requested screens and selected data to a display PC. */
  sync(id: string): Promise<void> {
    return this.queueFor(id).run(() => this.push(id));
  }

  /** Sends one authenticated request to a display PC and validates the state it reports. */
  private async request(
    peer: { endpoint: string; secret: string; id?: string },
    method: 'GET',
    path: typeof VISTA_DISPLAY_PATH.state,
  ): Promise<NodeState>;
  private async request<P extends DisplayPostPath>(
    peer: { endpoint: string; secret: string; id?: string },
    method: 'POST',
    path: P,
    body: DisplayRequest<P>,
  ): Promise<NodeState>;
  private async request(
    peer: { endpoint: string; secret: string; id?: string },
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<NodeState> {
    return NodeStateSchema.parse(await requestVista(peer.endpoint, peer.secret, method, path, body, peer.id));
  }

  private owner(): DisplayOwner {
    return { controllerId: this.localId, controllerGeneration: this.state.document.generation };
  }

  private queueFor(id: string): SerialQueue {
    let queue = this.queues.get(id);
    if (!queue) {
      queue = new SerialQueue();
      this.queues.set(id, queue);
    }
    return queue;
  }

  private async push(id: string): Promise<void> {
    const peer = this.state.document.peers.find((candidate) => candidate.id === id);
    if (!peer) return;
    try {
      this.assertControllerRole();
      let node = await this.request(peer, 'POST', VISTA_DISPLAY_PATH.register, this.owner());
      const screenErrors = new Map<string, string>();
      for (const config of peer.desired) {
        const actual = node.screens.find((screen) => screen.config.id === config.id);
        const conflict = screenConflict(config, actual?.config);
        if (conflict) screenErrors.set(config.id, conflict);
        else if (actual?.appliedRevision !== config.revision) {
          try {
            node = await this.request(peer, 'POST', VISTA_DISPLAY_PATH.apply, { ...this.owner(), config });
          } catch (error) {
            screenErrors.set(config.id, messageOf(error));
          }
        }
      }
      // Failed configuration applies retain the display's previous selection.
      // Continue delivering to the configurations that are actually persisted.
      const selected = new Set(node.screens.flatMap(({ config }) => config.selections.map(snapshotKey)));
      const entries = this.state.getEntries().filter((entry) => selected.has(snapshotKey(entry.snapshot)));
      const configs = node.screens.map(({ config }) => ({ id: config.id, revision: config.revision }));
      const signature = JSON.stringify({
        entries: entries.map((entry) => [
          entry.snapshot.sourceId,
          entry.snapshot.subjectId,
          entry.snapshot.revision,
          entry.state,
        ]),
        configs,
      });
      // Heartbeats still refresh source freshness. The receiver separately acknowledges actual rendering.
      const elapsed = Date.now() - (this.frameAt.get(peer.id) ?? 0);
      if (
        this.signatures.get(peer.id) !== signature ||
        elapsed < 0 ||
        elapsed > 1000 ||
        node.identity.bootId !== this.views.get(peer.id)?.node?.identity.bootId
      ) {
        node = await this.request(peer, 'POST', VISTA_DISPLAY_PATH.frame, {
          ...this.owner(),
          sequence: this.sequence++,
          configs,
          entries,
        });
        this.signatures.set(peer.id, signature);
        this.frameAt.set(peer.id, Date.now());
      }
      this.screenErrors.set(peer.id, screenErrors);
      this.views.set(peer.id, { id: peer.id, endpoint: peer.endpoint, node, error: null });
    } catch (error) {
      this.views.set(peer.id, {
        id: peer.id,
        endpoint: peer.endpoint,
        node: this.views.get(peer.id)?.node ?? null,
        error: messageOf(error),
      });
    }
  }
}
