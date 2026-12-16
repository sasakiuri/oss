// SPDX-License-Identifier: MIT

/** Update channels between Vista's main process and its preload script. */
export const VISTA_CHANNEL = {
  updatesState: 'vista:updates-state',
  updatesCheck: 'vista:updates-check',
  updatesInstall: 'vista:updates-install',
  updatesChanged: 'vista:updates-changed',
} as const;
