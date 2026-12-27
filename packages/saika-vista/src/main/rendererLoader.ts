// SPDX-License-Identifier: Apache-2.0
import { resolveDevServerUrl } from '@sasakiuri/saika-platform/dev-server';
import { app, dialog, type BrowserWindow } from 'electron';

/**
 * Returns a function that loads the renderer into a window: the operator, or the audience view of a
 * screen. Keep rejected file URLs in the private log, away from the audience.
 */
export function rendererLoader(
  indexFile: string,
  quitting: () => boolean,
  logError: (message: string, error: unknown) => void,
): (window: BrowserWindow, screenId?: string) => void {
  async function load(window: BrowserWindow, screenId?: string): Promise<void> {
    try {
      const dev = process.env.VITE_DEV_SERVER_URL;
      const devServer = resolveDevServerUrl(app.isPackaged, dev);
      if (app.isPackaged === false && dev && !devServer) {
        if (!quitting() && !window.isDestroyed())
          dialog.showErrorBox('Saika Vista', 'The development renderer must be local');
        return;
      }
      if (devServer) {
        const url = new URL(devServer);
        if (screenId) url.searchParams.set('screen', screenId);
        await window.loadURL(url.href);
      } else await window.loadFile(indexFile, { query: screenId ? { screen: screenId } : {} });
    } catch (error) {
      if (quitting() || window.isDestroyed()) return;
      logError('Renderer load failed', error);
      // A renderer can crash before loadFile settles. Let the operator reopen it even
      // if the rejection arrives before Electron marks the web contents as crashed.
      if (screenId && window.webContents.isCrashed()) return;
      await dialog.showMessageBox({
        type: 'error',
        title: 'Saika Vista',
        message: screenId ? 'The audience screen could not load.' : 'The operator window could not load.',
        detail: 'Check logs/error.log for details.',
      });
    }
  }
  return (window, screenId) => {
    void load(window, screenId).catch((error: unknown) => logError('Renderer notification failed', error));
  };
}
