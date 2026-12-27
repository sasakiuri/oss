// SPDX-License-Identifier: Apache-2.0
import { app } from 'electron';

export interface InstallLifecycleOptions {
  /** Stops the running application before the installer starts. */
  stop: () => Promise<void>;
  /** Shows the installation failure, after the stop has settled and before the current version restarts. */
  reportFailure: (message: string) => void;
  /** Records a failed stop; the current version still restarts. */
  logStopFailure?: (error: unknown) => void;
}

/**
 * Installation shutdown and recovery. `prepare` is the updater's `beforeInstall`: it stops the application and
 * releases the single-instance lock so the installed version can start. After preparation began, the first updater
 * error restarts the current version, because its services have stopped or are stopping.
 */
export class InstallLifecycle {
  private stopping: Promise<void> | null = null;
  private recovering = false;

  constructor(private readonly options: InstallLifecycleOptions) {}

  /** True once installation began; from then on the installer or the recovery, not a normal quit, ends the application. */
  get preparing(): boolean {
    return this.stopping !== null;
  }

  async prepare(): Promise<void> {
    this.stopping = this.stop();
    await this.stopping;
    app.releaseSingleInstanceLock();
  }

  // Begin shutdown synchronously, but record even an immediate throw as a rejected stop for recover().
  private async stop(): Promise<void> {
    return this.options.stop();
  }

  /** Call with each updater error. Only the first error after preparation began restarts the current version. */
  recover(message: string): void {
    const stopping = this.stopping;
    if (!stopping || this.recovering) return;
    this.recovering = true;
    // Let a pending IPC reply and the error state reach the renderer before the dialog blocks the main process.
    setImmediate(() => {
      // Both reports are best effort. A broken logger must not suppress the dialog, and neither failure
      // should strand an application whose services have already stopped.
      void stopping
        .catch((error: unknown) => this.options.logStopFailure?.(error))
        .catch(() => undefined)
        .then(() => this.options.reportFailure(message))
        .catch(() => undefined)
        .then(() => {
          app.relaunch();
          app.quit();
        });
    });
  }
}
