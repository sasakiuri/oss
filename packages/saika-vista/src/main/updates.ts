// SPDX-License-Identifier: Apache-2.0
import { InstallLifecycle, UpdaterService } from '@sasakiuri/saika-updater/main';
import { app, dialog, type BrowserWindow } from 'electron';

import { vistaEvents } from '../shared/ipc';

/** Shutdown progress shared by normal quit and update installation. */
export interface ShutdownState {
  /** Vista is stopping for good, so a quit is no longer intercepted to stop the application first. */
  quitting: boolean;
}

/**
 * The update service. Installing asks the operator, stops the application and releases the
 * single-instance lock first. An installer error after that restarts the current version once.
 * While `install.preparing`, operator commands and normal quit are refused.
 */
export function createUpdater({
  shutdown,
  operator,
  stop,
}: {
  shutdown: ShutdownState;
  /** The operator window while it exists. */
  operator: () => BrowserWindow | null;
  /** Stops the running application. */
  stop: () => Promise<void>;
}): { updater: UpdaterService; install: InstallLifecycle } {
  const install = new InstallLifecycle({
    stop,
    reportFailure: (message) => {
      shutdown.quitting = true;
      dialog.showErrorBox(
        'Vista update could not be installed',
        `${message}\nVista will restart with the current version.`,
      );
    },
  });
  const updater = new UpdaterService({
    isPackaged: app.isPackaged,
    currentVersion: app.getVersion(),
    metadataNamespace: 'vista',
    autoInstallOnAppQuit: false,
    onStateChange: (state) => {
      if (state.status === 'error') install.recover(state.errorMessage ?? 'Installation failed.');
      const window = operator();
      if (!window || window.isDestroyed()) return;
      try {
        window.webContents.send(vistaEvents.channels.updateStateChanged, state);
      } catch {
        // The operator renderer can close between the window check and the notification.
      }
    },
    beforeInstall: async () => {
      const window = operator();
      if (!window || window.isDestroyed()) throw new Error('Open the operator window to install the update.');
      const confirmation = await dialog.showMessageBox(window, {
        type: 'question',
        title: 'Install Vista update',
        message: 'Restart Vista and install the downloaded update?',
        detail:
          'Audience windows on this PC will close. Connected display PCs will briefly lose their controller connection.',
        buttons: ['Restart and install', 'Cancel'],
        defaultId: 1,
        cancelId: 1,
      });
      if (confirmation.response !== 0) throw new Error('Update installation was cancelled.');
      if (shutdown.quitting) throw new Error('Vista is already shutting down.');
      await install.prepare();
      shutdown.quitting = true;
    },
  });
  return { updater, install };
}
