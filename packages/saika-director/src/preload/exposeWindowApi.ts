// SPDX-License-Identifier: Apache-2.0
import { createEventBridge, createProcedureBridges } from '@sasakiuri/saika-ipc/preload';
import { contextBridge, ipcRenderer } from 'electron';

import { eventsContract } from '@/shared/ipc/contracts';
import {
  BOARD_ARGUMENT,
  BOARD_SWITCH,
  OPERATOR_ARGUMENT,
  boardEventAllowed,
  boardQueryAllowed,
  isBoardType,
} from '@/shared/ipc/boardChannels';
import { directorBridgeContracts } from '@/shared/ipc/directorBridgeContracts';
import type { ElectronAPI } from '@/shared/types/ElectronAPI';

declare const __APP_VERSION__: string;

const bridge = createProcedureBridges(ipcRenderer, directorBridgeContracts);

const electronAPI: ElectronAPI = {
  ...bridge,
  appVersion: __APP_VERSION__,
  on: createEventBridge(ipcRenderer, eventsContract, 'parsed'),
};

/** Main independently authorizes every call against its registered WebContents and window configuration. */
function boardAPI(type: string) {
  if (!isBoardType(type)) throw new Error('Unknown board type');
  const namespaces: Record<string, unknown> = {};
  for (const [namespace, contract] of Object.entries(directorBridgeContracts)) {
    const methods: Record<string, unknown> = bridge[namespace as keyof typeof bridge];
    const channels: Record<string, string> = contract.channels;
    const allowed = Object.entries(methods).filter(([key]) => boardQueryAllowed(type, channels[key]!));
    if (allowed.length) namespaces[namespace] = Object.fromEntries(allowed);
  }
  const events = Object.entries(electronAPI.on).filter(([key]) =>
    boardEventAllowed(type, eventsContract.channels[key as keyof typeof eventsContract.channels]),
  );
  return { ...namespaces, appVersion: electronAPI.appVersion, on: Object.fromEntries(events) };
}

export function exposeWindowApi(argv: readonly string[]): void {
  // Chromium can drop the trailing '=' on an empty board argument. Never infer operator access from absence.
  const roles = argv.filter(
    (arg) => arg === OPERATOR_ARGUMENT || arg === BOARD_SWITCH || arg.startsWith(BOARD_ARGUMENT),
  );
  const [role] = roles;
  if (!role || roles.length !== 1) throw new Error('Missing or ambiguous window role');
  contextBridge.exposeInMainWorld(
    'electronAPI',
    role === OPERATOR_ARGUMENT ? electronAPI : boardAPI(role.slice(BOARD_ARGUMENT.length)),
  );
}
