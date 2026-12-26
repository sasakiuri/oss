// SPDX-License-Identifier: Apache-2.0
import type { ScreenConfig } from '../shared/model';

import type { DesktopPort } from './DesktopPort';
import type { DisplayOwner } from './displayRequests';
import type { DisplayState } from './DisplayState';
import { messageOf } from './document';

type RemoteAuthority = { owner: DisplayOwner; secret: string };

/** Applies local and remote requests to this PC's saved screens and audience windows. */
export class LocalScreens {
  private readonly startupFailures = new Map<string, string>();

  constructor(
    private readonly state: DisplayState,
    private readonly desktop: DesktopPort,
  ) {}

  restore(): void {
    for (const config of this.state.document.screens) {
      if (!config.autoStart) continue;
      try {
        this.show(config);
      } catch (error) {
        this.startupFailures.set(config.id, messageOf(error));
      }
    }
  }

  startupErrors(): string[] {
    return this.state.document.screens.flatMap((config) => this.startupFailures.get(config.id) ?? []);
  }

  async apply(config: ScreenConfig, authority?: RemoteAuthority): Promise<void> {
    await this.state.apply(config, this.desktop.monitors(), authority?.owner, authority?.secret);
    this.show(config);
  }

  identify(screenId: string): void {
    this.show(this.state.identifyScreen(screenId));
  }

  open(screenId: string): void {
    const config = this.state.document.screens.find((screen) => screen.id === screenId);
    if (!config) throw new Error('Screen not found');
    this.show(config);
  }

  async remove(screenId: string, authority?: RemoteAuthority): Promise<void> {
    await this.state.remove(screenId, authority?.owner, authority?.secret);
    this.startupFailures.delete(screenId);
    this.desktop.close(screenId);
  }

  private show(config: ScreenConfig): void {
    this.desktop.open(config);
    this.startupFailures.delete(config.id);
  }
}
