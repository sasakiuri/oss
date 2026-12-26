// SPDX-License-Identifier: Apache-2.0
import { vi, type Mock } from 'vitest';

type CloseHandler = (event: { preventDefault: () => void }) => void;

/** Callbacks the main entry point registers on the mocked window, captured for the test to fire. */
export interface ElectronMainMock {
  userDataPath: string;
  /** What `app.isPackaged` reports (unpackaged by default, as in development and E2E). */
  isPackaged: boolean;
  /** The options of each BrowserWindow the main entry point creates. */
  windowOptions: unknown[];
  didFinishLoad: (() => void) | null;
  closeHandler: CloseHandler | null;
  /** The window's `closed` handlers, in registration order. */
  closedHandlers: (() => void)[];
  /** The app's `will-quit` handlers, in registration order. */
  willQuitHandlers: (() => void)[];
  showMessageBox: Mock;
}

export function createElectronMainMock(userDataPath: string): ElectronMainMock {
  return {
    userDataPath,
    isPackaged: false,
    windowOptions: [],
    didFinishLoad: null,
    closeHandler: null,
    closedHandlers: [],
    willQuitHandlers: [],
    showMessageBox: vi.fn().mockResolvedValue({ response: 1 }),
  };
}

/** Replaces `electron` for the next import of the main entry point (call after `vi.resetModules()`). */
export function mockElectronMain(electron: ElectronMainMock): void {
  vi.doMock('electron', () => {
    class BrowserWindow {
      constructor(options: unknown) {
        electron.windowOptions.push(options);
      }

      webContents = {
        on: vi.fn(),
        once: vi.fn((event: string, callback: () => void) => {
          if (event === 'did-finish-load') {
            electron.didFinishLoad = callback;
          }
        }),
        setWindowOpenHandler: vi.fn(),
        getURL: vi.fn(() => ''),
        session: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() },
        openDevTools: vi.fn(),
        send: vi.fn(),
      };

      loadURL = vi.fn();
      loadFile = vi.fn();
      on = vi.fn((event: string, callback: CloseHandler) => {
        if (event === 'close') {
          electron.closeHandler = callback;
        }
      });
      once = vi.fn((event: string, callback: () => void) => {
        if (event === 'closed') {
          electron.closedHandlers.push(callback);
        }
      });
      close = vi.fn();
      destroy = vi.fn();
      minimize = vi.fn();
      maximize = vi.fn();
      unmaximize = vi.fn();
      isMaximized = vi.fn(() => false);
      setFullScreen = vi.fn();
      isFullScreen = vi.fn(() => false);
      isDestroyed = vi.fn(() => false);
      isMinimized = vi.fn(() => false);
      restore = vi.fn();
      show = vi.fn();
      focus = vi.fn();
      isFocused = vi.fn(() => true);
      moveTop = vi.fn();
      setAlwaysOnTop = vi.fn();
    }

    return {
      ipcMain: { handle: vi.fn(), removeHandler: vi.fn() },
      app: {
        getVersion: () => '0.0.0',
        get isPackaged() {
          return electron.isPackaged;
        },
        commandLine: {
          appendSwitch: vi.fn(),
          getSwitchValue: vi.fn(() => ''),
        },
        whenReady: vi.fn(() => Promise.resolve()),
        on: vi.fn(),
        once: vi.fn((event: string, callback: () => void) => {
          if (event === 'will-quit') {
            electron.willQuitHandlers.push(callback);
          }
        }),
        getPath: vi.fn(() => electron.userDataPath),
        requestSingleInstanceLock: vi.fn(() => true),
        quit: vi.fn(),
        focus: vi.fn(),
      },
      powerMonitor: { on: vi.fn(), off: vi.fn() },
      BrowserWindow,
      // AppUpdater registers its install-restart listener when the main window is bound.
      autoUpdater: { on: vi.fn() },
      dialog: {
        showMessageBox: electron.showMessageBox,
      },
      Menu: {
        setApplicationMenu: vi.fn(),
      },
    };
  });
}
