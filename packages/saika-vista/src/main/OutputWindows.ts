// SPDX-License-Identifier: Apache-2.0
import { protectWindow } from '@sasakiuri/saika-platform/window';
import { BrowserWindow, powerSaveBlocker, screen, type WebContents } from 'electron';

import { vistaEvents } from '../shared/ipc';
import type { ScreenConfig } from '../shared/model';

type Output = { window: BrowserWindow; revision: number | null; renderedAt: number };

/** One full-screen audience window per screen, and the display-sleep block held while any is open. */
export class OutputWindows {
  private readonly outputs = new Map<string, Output>();
  private readonly screenIds = new WeakMap<WebContents, string>();
  private powerBlock: number | null = null;

  constructor(
    private readonly options: {
      icon: string;
      preload: string;
      /** Loads the audience renderer for a screen and reports a load failure. */
      load(window: BrowserWindow, screenId: string): void;
      /** Runs after an audience window has closed. */
      closed(): void;
    },
  ) {}

  open(config: ScreenConfig): void {
    const display = screen.getAllDisplays().find((monitor) => String(monitor.id) === config.monitorId);
    if (!display) throw new Error('The saved monitor is not connected. Select the replacement monitor explicitly.');
    const existing = this.outputs.get(config.id);
    if (existing && !existing.window.isDestroyed() && !existing.window.webContents.isCrashed()) {
      existing.window.setBounds(display.bounds);
      existing.window.setFullScreen(true);
      existing.window.showInactive();
      existing.window.webContents.send(vistaEvents.channels.changed);
      return;
    }
    const window = new BrowserWindow({
      ...display.bounds,
      title: config.name,
      icon: this.options.icon,
      backgroundColor: '#10191d',
      frame: false,
      fullscreen: true,
      autoHideMenuBar: true,
      show: false,
      webPreferences: {
        preload: this.options.preload,
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        backgroundThrottling: false,
      },
    });
    protectWindow(window);
    // Reloading a crashed WebContents can leave its main frame detached even after did-finish-load.
    // Register a fresh owner first so late events from the old one cannot revoke its access.
    const output: Output = { window, revision: null, renderedAt: 0 };
    this.outputs.set(config.id, output);
    this.screenIds.set(window.webContents, config.id);
    if (existing && !existing.window.isDestroyed()) existing.window.destroy();
    window.on('ready-to-show', () => window.showInactive());
    window.on('closed', () => {
      if (this.outputs.get(config.id) !== output) return;
      this.outputs.delete(config.id);
      this.maintainPower();
      this.options.closed();
    });
    window.webContents.on('render-process-gone', () => {
      output.revision = null;
      output.renderedAt = 0;
    });
    window.webContents.on('unresponsive', () => {
      output.renderedAt = 0;
    });
    this.options.load(window, config.id);
    this.maintainPower();
  }

  close(id: string): void {
    this.outputs.get(id)?.window.close();
  }

  has(id: string): boolean {
    return this.outputs.has(id);
  }

  /** The last confirmed revision, and whether the window confirmed rendering within four seconds. */
  status(id: string): { revision: number | null; alive: boolean } {
    const output = this.outputs.get(id);
    if (!output) return { revision: null, alive: false };
    const elapsed = Date.now() - output.renderedAt;
    if (elapsed < 0 || elapsed >= 4000) output.renderedAt = 0;
    return { revision: output.revision, alive: output.renderedAt !== 0 };
  }

  /** The screen shown by the audience window that owns these web contents. */
  screenOf(contents: WebContents): string | undefined {
    // A closed or replaced window can still send late IPC for a reused screen ID.
    const id = this.screenIds.get(contents);
    return id !== undefined && this.outputs.get(id)?.window.webContents === contents ? id : undefined;
  }

  rendered(id: string, revision: number): void {
    const output = this.outputs.get(id);
    if (!output) return;
    output.revision = revision;
    output.renderedAt = Date.now();
  }

  /** Asks every open audience window to reload its state. */
  notify(): void {
    for (const output of this.outputs.values())
      if (!output.window.isDestroyed()) output.window.webContents.send(vistaEvents.channels.changed);
  }

  private maintainPower(): void {
    if (this.outputs.size && this.powerBlock === null)
      this.powerBlock = powerSaveBlocker.start('prevent-display-sleep');
    else if (!this.outputs.size && this.powerBlock !== null) {
      powerSaveBlocker.stop(this.powerBlock);
      this.powerBlock = null;
    }
  }
}
