// SPDX-License-Identifier: Apache-2.0
import { X509Certificate } from 'node:crypto';
import { readFile } from 'node:fs/promises';

import { app, BrowserWindow, dialog, session, type Certificate } from 'electron';
import { z } from 'zod';

const displayConfig = z.object({
  origin: z.string().url(),
  viewerFingerprint: z.string().regex(/^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i),
});

/** Opens the enrolled Results Book display as a read-only companion to a role window. */
export async function openPublicationWindow(parent: BrowserWindow): Promise<void> {
  const file = app.commandLine.getSwitchValue('results-book-display');
  if (!file) return;
  let window: BrowserWindow | undefined;
  try {
    const config = displayConfig.parse(JSON.parse(await readFile(file, 'utf8')));
    const url = new URL(config.origin);
    if (url.protocol !== 'https:' || url.href !== url.origin + '/')
      throw new Error('Expected an HTTPS display origin.');
    if (parent.isDestroyed()) return;
    const viewer = session.fromPartition('results-book-viewer', { cache: false });
    viewer.setPermissionCheckHandler(() => false);
    viewer.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    viewer.webRequest.onBeforeRequest((request, reply) => {
      const target = new URL(request.url);
      const display = target.origin === url.origin && request.method === 'GET';
      const socket = target.protocol === 'wss:' && target.host === url.host && target.pathname === '/subscriptions';
      reply({ cancel: !display && !socket });
    });
    window = new BrowserWindow({
      parent,
      width: 900,
      height: 640,
      title: 'Results Book',
      webPreferences: { session: viewer, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('select-client-certificate', (event, requested, certificates, select) => {
      event.preventDefault();
      const enrolled =
        requested === url.origin || requested === url.href || requested === url.hostname + ':' + (url.port || '443')
          ? certificates.find(
              (cert) => new X509Certificate(cert.data).fingerprint256 === config.viewerFingerprint.toUpperCase(),
            )
          : undefined;
      // Electron accepts an empty selection when the enrolled certificate is unavailable.
      (select as (certificate?: Certificate) => void)(enrolled);
    });
    const preventDownload = (event: Electron.Event) => event.preventDefault();
    viewer.on('will-download', preventDownload);
    window.once('closed', () => viewer.removeListener('will-download', preventDownload));
    await window.loadURL(url.href);
  } catch (error) {
    if (window && !window.isDestroyed()) window.close();
    if (!parent.isDestroyed())
      await dialog.showMessageBox(parent, {
        type: 'error',
        title: 'Results Book',
        message: error instanceof Error ? error.message : String(error),
      });
  }
}
