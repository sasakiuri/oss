// SPDX-License-Identifier: Apache-2.0
import { protectWindow } from '@sasakiuri/saika-platform/window';
import { BrowserWindow, type BrowserWindowConstructorOptions } from 'electron';

import { SHOT_INJECTION_ARGUMENT } from '@/shared/ipc/contracts';
import { OPERATOR_ARGUMENT } from '@/shared/ipc/contracts/window.contract';

export interface CreateMainWindowOptionsParams {
  isPackaged: boolean;
  preloadPath: string;
  useNativeWindowFrame?: boolean;
  /** Tells the preload to expose shot injection; main serves it only in unpackaged builds. */
  shotInjection?: boolean;
}

export function createMainWindowOptions({
  isPackaged,
  preloadPath,
  useNativeWindowFrame = false,
  shotInjection = false,
}: CreateMainWindowOptionsParams): BrowserWindowConstructorOptions {
  return {
    width: 1280,
    height: 800,
    frame: useNativeWindowFrame,
    fullscreen: isPackaged,
    webPreferences: {
      preload: preloadPath,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      additionalArguments:
        shotInjection && !isPackaged ? [OPERATOR_ARGUMENT, SHOT_INJECTION_ARGUMENT] : [OPERATOR_ARGUMENT],
    },
  };
}

/** Creates the main window and keeps it on the page main loads into it. */
export function createMainWindow(params: CreateMainWindowOptionsParams): BrowserWindow {
  const window = new BrowserWindow(createMainWindowOptions(params));
  protectWindow(window);
  return window;
}
