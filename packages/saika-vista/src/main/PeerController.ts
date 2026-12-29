// SPDX-License-Identifier: Apache-2.0
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import { requestVista } from '@sasakiuri/saika-protocol/vista-node';

import { NodeStateSchema, type NodeState, type PeerView, type ScreenConfig } from '../shared/model';

import { VISTA_DISPLAY_PATH, type DisplayOwner, type DisplayPostPath, type DisplayRequest } from './displayRequests';
import type { DisplayState } from './DisplayState';
import { Endpoint, messageOf, type Document } from './document';
import { nextPeerFrame, type PeerDelivery } from './peerFrame';
import { peerView, screenConflict } from './peerView';

type Peer = Document['peers'][number];

/**
 * Controls paired display PCs. Every request to one display PC that changes or relies on its
 * screens runs in that PC's queue, so a late response cannot undo a newer change.
 */
export class PeerController {
  private sequence = 0;
  private readonly deliveries = new Map<string, PeerDelivery>();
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
    const screens: ScreenConfig[] = [];
    for (const peer of this.state.document.peers) {
      for (const screen of peer.desired) screens.push(screen);
      const node = this.deliveries.get(peer.id)?.view.node;
      if (!node) continue;
      for (const screen of node.screens) screens.push(screen.config);
    }
    return screens;
  }

  /** The operator's view of each display PC: requested settings merged with its last confirmed state. */
  list(): PeerView[] {
    return this.state.document.peers.map((peer) => {
      const delivery = this.deliveries.get(peer.id);
      return peerView(peer, delivery?.view, delivery?.screenErrors);
    });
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
      const id = node.identity.sourceId;
      const previous = this.deliveries.get(id);
      // Registration overwrites the reported boot ID. Compare it now, before the next frame sees the new view.
      const sameSession =
        previous?.view.node?.identity.bootId === registered.identity.bootId &&
        this.state.document.peers.some((peer) => peer.id === id && peer.secret === secret);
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
      this.deliveries.set(id, {
        ...(sameSession ? previous : undefined),
        view: { id, endpoint, node: registered, error: null },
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
      this.deliveries.delete(peer.id);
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
    const delivery = this.deliveries.get(peer.id);
    const error = delivery?.view.error ?? delivery?.screenErrors?.get(config.id);
    if (error) throw new Error(error);
    return delivery?.view.node?.persistenceError ?? null;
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
      if (removed.screens.some(({ config }) => config.id === screenId))
        throw new Error('The display PC still reports the screen after removal');
      await this.state.transact((document) => ({
        ...document,
        peers: document.peers.map((saved) =>
          saved.id !== peer.id
            ? saved
            : { ...saved, desired: saved.desired.filter((screen) => screen.id !== screenId) },
        ),
      }));
      // Polling combines desired and confirmed selections. Retire both now, even if the next sync fails.
      const previous = this.deliveries.get(id);
      const screenErrors = new Map(previous?.screenErrors);
      screenErrors.delete(screenId);
      this.deliveries.set(id, {
        view: { id, endpoint: peer.endpoint, node: removed, error: previous?.view.error ?? null },
        screenErrors,
      });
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
    const node = NodeStateSchema.parse(await requestVista(peer.endpoint, peer.secret, method, path, body, peer.id));
    // A display may restart, but the state driving screen delivery must still
    // describe the paired PC and acknowledge the requested controller.
    if (peer.id !== undefined && (node.identity.kind !== 'display' || node.identity.sourceId !== peer.id))
      throw new Error('The display PC reported a different identity');
    if (method === 'POST') {
      const expected = path === VISTA_DISPLAY_PATH.release ? null : this.localId;
      if (node.controllerId !== expected) throw new Error('The display PC reported an unexpected controller');
    }
    return node;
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
      const previous = this.deliveries.get(peer.id);
      const frame = nextPeerFrame(this.state, node, previous);
      let sent = previous?.sent;
      if (frame) {
        node = await this.request(peer, 'POST', VISTA_DISPLAY_PATH.frame, {
          ...this.owner(),
          sequence: this.sequence++,
          configs: frame.configs,
          entries: frame.entries,
        });
        sent = { signature: frame.signature, at: Date.now() };
      }
      this.deliveries.set(peer.id, {
        view: { id: peer.id, endpoint: peer.endpoint, node, error: null },
        screenErrors,
        sent,
      });
    } catch (error) {
      // A failed attempt leaves the last successful frame and per-screen diagnostics intact.
      const previous = this.deliveries.get(peer.id);
      this.deliveries.set(peer.id, {
        ...previous,
        view: {
          id: peer.id,
          endpoint: peer.endpoint,
          node: previous?.view.node ?? null,
          error: messageOf(error),
        },
      });
    }
  }
}
