// SPDX-License-Identifier: Apache-2.0
import { randomUUID, X509Certificate } from 'node:crypto';
import { constants, lstat, open } from 'node:fs/promises';

import { app, BrowserWindow, dialog, session, type Certificate } from 'electron';
import { z } from 'zod';

const displayConfig = z.strictObject({
  origin: z.string().regex(/^https:\/\/(?:\[[a-f0-9:.]+\]|[^\s\p{Cc}\\/:@?#]+)(?::\d{1,5})?\/?$/iu),
  viewerFingerprint: z.string().regex(/^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i),
});

async function readEnrollment(file: string) {
  const entry = await lstat(file, { bigint: true });
  if (!entry.isFile() || entry.nlink !== 1n) throw new Error('Invalid enrollment file');
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat({ bigint: true });
    if (!stat.isFile() || stat.nlink !== 1n || stat.dev !== entry.dev || stat.ino !== entry.ino || stat.size > 65536n)
      throw new Error('Invalid enrollment file');
    // Read one byte beyond the observed size so a growing file cannot bypass the bound.
    const buffer = Buffer.alloc(Number(stat.size) + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, null);
      if (!bytesRead) break;
      length += bytesRead;
    }
    if (length !== Number(stat.size)) throw new Error('Enrollment file changed');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, length));
    const config = displayConfig.parse(JSON.parse(text));
    // Exactly two string keys and two string values. JSON.parse alone discards duplicate keys.
    if (text.match(/"(?:[^"\\]|\\.)*"/gu)?.length !== 4) throw new Error('Ambiguous enrollment');
    const url = new URL(config.origin);
    if (url.href !== url.origin + '/' || url.port === '0') throw new Error('Invalid display origin');
    return { url, fingerprint: config.viewerFingerprint.toUpperCase() };
  } finally {
    await handle.close();
  }
}

function permittedRequest(url: URL, request: { url: string; method: string }): boolean {
  if (request.method !== 'GET' || !URL.canParse(request.url)) return false;
  const target = new URL(request.url);
  if (target.username || target.password) return false;
  return (
    (target.protocol === 'https:' && target.origin === url.origin) ||
    target.href === 'wss://' + url.host + '/subscriptions'
  );
}

function matchesFingerprint(certificate: Certificate, fingerprint: string): boolean {
  try {
    return new X509Certificate(certificate.data).fingerprint256 === fingerprint;
  } catch {
    return false;
  }
}

async function reportFailure(parent: BrowserWindow, message: string): Promise<void> {
  if (parent.isDestroyed()) return;
  try {
    await dialog.showMessageBox(parent, { type: 'error', title: 'Results Book', message });
  } catch {
    // The role can quit while the dialog is opening. Do not turn a viewer failure into a main-process failure.
  }
}

/** Opens the enrolled Results Book display as a read-only companion to a role window. */
export async function openPublicationWindow(parent: BrowserWindow): Promise<void> {
  const file = app.commandLine.getSwitchValue('results-book-display');
  if (!file) return;
  let window: BrowserWindow | undefined;
  let certificateDenied = false;
  try {
    const { url, fingerprint } = await readEnrollment(file);
    if (parent.isDestroyed()) return;
    // Disabling the HTTP cache does not isolate client certificate choices, connections or cookies.
    const viewer = session.fromPartition('results-book-viewer-' + randomUUID(), { cache: false });
    viewer.setPermissionCheckHandler(() => false);
    viewer.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
    viewer.webRequest.onBeforeRequest((request, reply) => {
      reply({ cancel: !permittedRequest(url, request) });
    });
    window = new BrowserWindow({
      parent,
      width: 900,
      height: 640,
      title: 'Results Book',
      webPreferences: { session: viewer, sandbox: true, contextIsolation: true, nodeIntegration: false },
    });
    const display = window;
    const contents = display.webContents;
    contents.setWindowOpenHandler(() => ({ action: 'deny' }));
    contents.on('will-navigate', (event) => event.preventDefault());
    contents.on('will-frame-navigate', (event) => event.preventDefault());
    contents.on('will-redirect', (event) => event.preventDefault());
    contents.on('will-attach-webview', (event) => event.preventDefault());
    contents.on('select-client-certificate', (event, requested, certificates, select) => {
      event.preventDefault();
      if (certificateDenied) return;
      const enrolled =
        requested === url.origin || requested === url.href || requested === url.hostname + ':' + (url.port || '443')
          ? certificates.find((cert) => matchesFingerprint(cert, fingerprint))
          : undefined;
      if (enrolled) {
        select(enrolled);
        return;
      }
      // Electron requires a real certificate. Cancel the viewer after the native event returns.
      certificateDenied = true;
      setImmediate(() => {
        if (display.isDestroyed()) return;
        display.destroy();
        void reportFailure(
          parent,
          'Could not select the enrolled viewer certificate. Check the origin and viewer fingerprint.',
        );
      });
    });
    const preventDownload = (event: Electron.Event) => event.preventDefault();
    viewer.on('will-download', preventDownload);
    window.once('closed', () => {
      viewer.removeListener('will-download', preventDownload);
      // A later viewer never shares this partition, including while cleanup is pending.
      void Promise.allSettled([viewer.closeAllConnections(), viewer.clearData()]);
    });
    await window.loadURL(url.href);
  } catch (error) {
    if (certificateDenied) return;
    if (window && !window.isDestroyed()) window.close();
    await reportFailure(
      parent,
      window
        ? error instanceof Error
          ? error.message
          : String(error)
        : 'Could not read the Results Book enrollment. Check the HTTPS origin and viewer fingerprint.',
    );
  }
}
