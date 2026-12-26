// SPDX-License-Identifier: Apache-2.0
/** Uses event.code so shortcuts work regardless of NumLock state. */

export const SHORTCUTS = {
  /** Switch to Preparation mode */
  PREPARATION: 'Numpad1',
  /** Switch to Match mode */
  MATCH: 'Numpad2',
  /** Next Stage */
  NEXT_STAGE: 'Numpad3',
  /** Auto zoom */
  AUTO_ZOOM: 'Numpad5',
  /** Print */
  PRINT: 'Numpad9',
  /** Toggle settings modal */
  SETTINGS: 'NumpadDecimal',
  /** Cycle zoom mode */
  ZOOM: 'Numpad6',
  /** Toggle fullscreen */
  FULLSCREEN: 'F11',
} as const;

/** How menus and help texts name each shortcut key. */
export const SHORTCUT_LABELS: Readonly<Record<keyof typeof SHORTCUTS, string>> = {
  PREPARATION: 'Numpad 1',
  MATCH: 'Numpad 2',
  NEXT_STAGE: 'Numpad 3',
  AUTO_ZOOM: 'Numpad 5',
  PRINT: 'Numpad 9',
  SETTINGS: 'Numpad .',
  ZOOM: 'Numpad 6',
  FULLSCREEN: 'F11',
};
