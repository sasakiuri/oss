// SPDX-License-Identifier: Apache-2.0
import type { BrowserWindow, IpcMainInvokeEvent, WebContents } from 'electron';

// Electron installs permission handlers per session. Opening a board must neither grant it
// the operator's clipboard access nor revoke that access from the operator.
const clipboardWriters = new WeakSet<WebContents>();

function mayWriteClipboard(
  contents: WebContents | null,
  permission: string,
  details: { isMainFrame: boolean },
): boolean {
  return (
    permission === 'clipboard-sanitized-write' && !!contents && clipboardWriters.has(contents) && details.isMainFrame
  );
}

/** An IPC request may outlive the document or web contents that originally sent it. */
export function isCurrentMainFrame({ sender, senderFrame }: IpcMainInvokeEvent): boolean {
  return (
    !!senderFrame &&
    !sender.isDestroyed() &&
    senderFrame === sender.mainFrame &&
    !senderFrame.isDestroyed() &&
    !senderFrame.detached
  );
}

/** Only main loads a document. The renderer may reload that document, including during development. */
export function protectWindow(window: BrowserWindow, options: { allowClipboardWrite?: boolean } = {}): void {
  const { webContents } = window;
  const isReload = (url: string) => !!url && url === webContents.getURL();
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-navigate', (details) => {
    if (!isReload(details.url)) details.preventDefault();
  });
  webContents.on('will-frame-navigate', (details) => {
    if (!details.isMainFrame || !isReload(details.url)) details.preventDefault();
  });
  webContents.on('will-redirect', (event) => event.preventDefault());
  webContents.on('will-attach-webview', (event) => event.preventDefault());
  if (options.allowClipboardWrite) clipboardWriters.add(webContents);
  else clipboardWriters.delete(webContents);
  webContents.session.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(mayWriteClipboard(contents, permission, details)),
  );
  webContents.session.setPermissionCheckHandler((contents, permission, _origin, details) =>
    mayWriteClipboard(contents, permission, details),
  );
}
