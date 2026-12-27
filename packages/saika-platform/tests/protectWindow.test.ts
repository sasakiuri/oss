// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from 'node:events';

import type { BrowserWindow, IpcMainInvokeEvent } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { isCurrentMainFrame, protectWindow } from '../src/protectWindow';

const PAGE_URL = 'file:///opt/saika-lane/resources/app.asar/dist/renderer/index.html';

function createProtectedWindow(currentUrl = PAGE_URL) {
  const webContents = Object.assign(new EventEmitter(), {
    getURL: vi.fn(() => currentUrl),
    setWindowOpenHandler: vi.fn(),
    session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
  });
  protectWindow({ webContents } as unknown as BrowserWindow);
  return webContents;
}

function navigate(webContents: EventEmitter, url: string): boolean {
  const details = { url, preventDefault: vi.fn() };
  webContents.emit('will-navigate', details, url);
  return details.preventDefault.mock.calls.length > 0;
}

describe('protectWindow', () => {
  it('denies every new window', () => {
    const webContents = createProtectedWindow();
    const handler = webContents.setWindowOpenHandler.mock.calls[0]![0] as (details: { url: string }) => unknown;

    expect(handler({ url: 'https://example.test/' })).toEqual({ action: 'deny' });
    expect(handler({ url: PAGE_URL })).toEqual({ action: 'deny' });
  });

  it.each([
    'file:///etc/passwd',
    'file:///opt/saika-lane/resources/app.asar/dist/renderer/print.html',
    'file:///opt/saika-lane/resources/app.asar/dist/renderer/index.html?screen=screen-two',
    'https://example.test/',
    'http://localhost:5173/',
  ])('blocks navigation from the loaded page to %s', (url) => {
    expect(navigate(createProtectedWindow(), url)).toBe(true);
  });

  it.each([
    PAGE_URL,
    'http://localhost:5173/',
    'http://localhost:5173/?screen=screen-one',
    'file:///renderer/print.html?sessionId=session-1&autoPrint=true',
  ])('allows a reload of the page it shows (%s)', (url) => {
    expect(navigate(createProtectedWindow(url), url)).toBe(false);
  });

  it('blocks navigation before any page is shown', () => {
    expect(navigate(createProtectedWindow(''), PAGE_URL)).toBe(true);
    expect(navigate(createProtectedWindow(''), '')).toBe(true);
  });

  it.each([
    ['will-frame-navigate', true, PAGE_URL, false],
    ['will-frame-navigate', false, PAGE_URL, true],
    ['will-frame-navigate', true, 'https://example.test/', true],
    ['will-frame-navigate', false, 'https://example.test/', true],
    ['will-redirect', true, 'https://example.test/', true],
    ['will-redirect', false, PAGE_URL, true],
  ] as const)('guards %s (main %s, url %s)', (event, isMainFrame, url, blocked) => {
    const preventDefault = vi.fn();
    createProtectedWindow().emit(event, { isMainFrame, url, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(blocked ? 1 : 0);
  });

  it('blocks webviews', () => {
    const webContents = createProtectedWindow();
    const event = { preventDefault: vi.fn() };

    webContents.emit('will-attach-webview', event, {}, {});

    expect(event.preventDefault).toHaveBeenCalledOnce();
  });

  it('denies permission requests and checks', () => {
    const { session } = createProtectedWindow();
    const request = session.setPermissionRequestHandler.mock.calls[0]![0] as (
      contents: unknown,
      permission: string,
      callback: (granted: boolean) => void,
    ) => void;
    const check = session.setPermissionCheckHandler.mock.calls[0]![0] as (
      contents: unknown,
      permission: string,
    ) => boolean;
    const callback = vi.fn();

    request({}, 'media', callback);

    expect(callback).toHaveBeenCalledExactlyOnceWith(false);
    expect(check({}, 'clipboard-read')).toBe(false);
  });

  it('keeps clipboard writes with the opted-in main frame when another window shares its session', () => {
    const operator = createProtectedWindow();
    const board = createProtectedWindow();
    board.session = operator.session;
    protectWindow({ webContents: operator } as unknown as BrowserWindow, { allowClipboardWrite: true });
    protectWindow({ webContents: board } as unknown as BrowserWindow);
    const request = board.session.setPermissionRequestHandler.mock.calls.at(-1)![0] as (
      contents: unknown,
      permission: string,
      callback: (granted: boolean) => void,
      details: { isMainFrame: boolean },
    ) => void;
    const check = board.session.setPermissionCheckHandler.mock.calls.at(-1)![0] as (
      contents: unknown,
      permission: string,
      origin: string,
      details: { isMainFrame: boolean },
    ) => boolean;
    for (const [contents, permission, isMainFrame, allowed] of [
      [operator, 'clipboard-sanitized-write', true, true],
      [operator, 'clipboard-sanitized-write', false, false],
      [operator, 'clipboard-read', true, false],
      [operator, 'media', true, false],
      [board, 'clipboard-sanitized-write', true, false],
      [null, 'clipboard-sanitized-write', true, false],
    ] as const) {
      const callback = vi.fn();
      request(contents, permission, callback, { isMainFrame });
      expect(callback).toHaveBeenCalledExactlyOnceWith(allowed);
      expect(check(contents, permission, PAGE_URL, { isMainFrame })).toBe(allowed);
    }
  });
});

describe('isCurrentMainFrame', () => {
  it('requires a live sender and its current, attached main frame', () => {
    const mainFrame = { isDestroyed: () => false, detached: false };
    const sender = { mainFrame, isDestroyed: () => false };
    const check = (senderFrame: unknown) => isCurrentMainFrame({ sender, senderFrame } as IpcMainInvokeEvent);
    expect(check(mainFrame)).toBe(true);
    expect(check(null)).toBe(false);
    expect(check({ ...mainFrame })).toBe(false);
    mainFrame.detached = true;
    expect(check(mainFrame)).toBe(false);
    mainFrame.detached = false;
    mainFrame.isDestroyed = () => true;
    expect(check(mainFrame)).toBe(false);
    mainFrame.isDestroyed = () => false;
    sender.isDestroyed = () => true;
    expect(check(mainFrame)).toBe(false);
  });
});
