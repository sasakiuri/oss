// SPDX-License-Identifier: Apache-2.0
import { EventEmitter } from 'node:events';

import type { BrowserWindow } from 'electron';
import { describe, expect, it, vi } from 'vitest';

import { hardenBrowserWindow } from '@/main/infrastructure/window/hardenBrowserWindow';

function createWindow(role: Parameters<typeof hardenBrowserWindow>[1]) {
  const webContents = Object.assign(new EventEmitter(), {
    getURL: vi.fn(() => 'file:///app/index.html'),
    setWindowOpenHandler: vi.fn(),
    session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
  });
  hardenBrowserWindow({ webContents } as unknown as BrowserWindow, role);
  return webContents;
}

describe('hardenBrowserWindow', () => {
  it.each(['operator', 'ranking-board', 'protest-print'] as const)(
    'keeps the %s window on its own document',
    (role) => {
      const contents = createWindow(role);
      const open = contents.setWindowOpenHandler.mock.calls[0]![0] as () => unknown;
      expect(open()).toEqual({ action: 'deny' });
      const preventDefault = vi.fn();
      contents.emit('will-navigate', { preventDefault, url: contents.getURL() });
      expect(preventDefault).not.toHaveBeenCalled();
      for (const event of ['will-navigate', 'will-frame-navigate', 'will-redirect', 'will-attach-webview']) {
        preventDefault.mockClear();
        contents.emit(event, { preventDefault, url: 'https://example.test/' });
        expect(preventDefault).toHaveBeenCalledOnce();
      }
      contents.getURL.mockReturnValue('');
      preventDefault.mockClear();
      contents.emit('will-navigate', { preventDefault, url: 'file:///app/index.html' });
      expect(preventDefault).toHaveBeenCalledOnce();
    },
  );

  it.each([
    ['operator', true],
    ['protest-print', true],
    ['ranking-board', false],
    ['results-list-print', false],
  ] as const)('applies the %s clipboard policy', (role, writable) => {
    const contents = createWindow(role);
    const check = contents.session.setPermissionCheckHandler.mock.calls[0]![0] as (
      contents: unknown,
      permission: string,
      origin: string,
      details: { isMainFrame: boolean },
    ) => boolean;
    expect(check(contents, 'clipboard-sanitized-write', '', { isMainFrame: true })).toBe(writable);
    expect(check(contents, 'clipboard-read', '', { isMainFrame: true })).toBe(false);
    expect(check(contents, 'geolocation', '', { isMainFrame: true })).toBe(false);
  });
});
