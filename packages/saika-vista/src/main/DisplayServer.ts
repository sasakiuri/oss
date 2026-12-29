// SPDX-License-Identifier: Apache-2.0
import type { VistaIdentity } from '@sasakiuri/saika-protocol/Vista';
import { createVistaHost, VistaListener } from '@sasakiuri/saika-protocol/vista-node';

import type { NodeState } from '../shared/model';

import { DISPLAY_REQUEST, OwnerSchema, VISTA_DISPLAY_PATH } from './displayRequests';
import type { DisplayState } from './DisplayState';
import { messageOf, withoutController } from './document';
import type { LocalScreens } from './LocalScreens';

/**
 * Serves this PC's screens to its controlling Vista and advertises it for discovery. Releasing or
 * revoking control rotates the pairing secret and restarts the listener.
 */
export class DisplayServer {
  private readonly listener: VistaListener;
  private releaseTask: Promise<void> | null = null;
  private listenerError: string | null = null;
  private stopped = false;

  constructor(
    identity: VistaIdentity,
    private readonly state: DisplayState,
    private readonly screens: LocalScreens,
    private readonly options: {
      /** This PC's current state, returned by every display request. */
      node(): NodeState;
      /** Reports a failure to finish a remote release after it was acknowledged. */
      releaseFailed(): void;
    },
  ) {
    this.listener = new VistaListener((port) =>
      createVistaHost({
        identity,
        secret: () => this.state.document.secret,
        port,
        handle: (method, path, body) => this.handle(method, path, body),
      }),
    );
  }

  get endpoints(): string[] {
    return this.listener.endpoints;
  }

  /**
   * Why controllers cannot connect to this PC: the listener could not start, or a remote release could not
   * restart it. Reported until the listener starts.
   */
  get error(): string | null {
    return this.listenerError;
  }

  async listen(): Promise<void> {
    // A failed retry may still have the old secret after acknowledging a remote release.
    if (this.stopped || this.state.document.releasing) return;
    try {
      await this.listener.replace(this.state.document.port, {
        save: async (port) => {
          if (port !== null && this.state.document.port !== port)
            await this.state.transact((document) => ({ ...document, port }));
        },
      });
      this.listenerError = null;
    } catch (error) {
      // A local listener failure must not prevent restoration or outgoing source acquisition.
      // Invalid authority and subsequent persistence failures still fail startup.
      if (!(error instanceof Error) || !('syscall' in error) || error.syscall !== 'listen') throw error;
      this.listenerError = `Display connections are unavailable on TCP port ${this.state.document.port}: ${messageOf(error)}. Resolve the port conflict or access restriction, then restart Vista.`;
    }
  }

  async stop(): Promise<void> {
    this.stopped = true;
    await this.releaseTask;
    await this.listener.dispose();
  }

  /**
   * Revokes the controller locally with a new pairing secret and restarts the listener. If the revocation
   * cannot be saved, resume serving a registered controller but keep an unfinished release offline.
   */
  async revoke(): Promise<void> {
    await this.releaseTask;
    await this.listener.replace(null);
    try {
      await this.state.transact(withoutController);
    } finally {
      await this.listen();
    }
  }

  private async handle(method: string, path: string, input: unknown): Promise<unknown> {
    this.state.assertNotReleasing(this.releaseTask !== null);
    const authoritySecret = this.state.document.secret;
    if (method === 'GET' && path === VISTA_DISPLAY_PATH.state) return this.options.node();
    if (method !== 'POST') throw new Error('Unsupported Vista operation');
    if (path === VISTA_DISPLAY_PATH.register) {
      await this.state.register(input, authoritySecret);
      return this.options.node();
    }
    const owner = OwnerSchema.parse(input);
    this.state.assertOwner(owner);
    if (path === VISTA_DISPLAY_PATH.apply) {
      const body = DISPLAY_REQUEST[path].parse(input);
      await this.screens.apply(body.config, { owner, secret: authoritySecret });
    } else if (path === VISTA_DISPLAY_PATH.frame) await this.state.receiveFrame(input, authoritySecret);
    else if (path === VISTA_DISPLAY_PATH.identify || path === VISTA_DISPLAY_PATH.remove) {
      const body = DISPLAY_REQUEST[path].parse(input);
      if (path === VISTA_DISPLAY_PATH.identify) this.screens.identify(body.screenId);
      else await this.screens.remove(body.screenId, { owner, secret: authoritySecret });
    } else if (path === VISTA_DISPLAY_PATH.release) {
      const persisted = this.state.release(owner, authoritySecret);
      // Register the whole release before yielding so local revocation and
      // shutdown also wait for its pending persistence and listener cleanup.
      // Let the authenticated release acknowledgement leave before rotating the listener.
      this.releaseTask = persisted
        .then(() => new Promise<void>((resolve) => setTimeout(resolve, 50)))
        .then(async () => {
          await this.listener.replace(null);
          await this.state.transact(withoutController);
          await this.listen();
        })
        .catch((error) => {
          this.listenerError = messageOf(error);
          this.options.releaseFailed();
        })
        .finally(() => {
          this.releaseTask = null;
        });
      await persisted;
    } else throw new Error('Unsupported Vista operation');
    return this.options.node();
  }
}
