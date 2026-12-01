import { createEventBridge, createProcedureBridges } from '@sasakiuri/saika-ipc/preload';
import { contextBridge, ipcRenderer } from 'electron';

import { eventsContract } from '@/shared/ipc/contracts';
import { directorBridgeContracts } from '@/shared/ipc/directorBridgeContracts';
import type { ElectronAPI } from '@/shared/types/ElectronAPI';

declare const __APP_VERSION__: string;

const bridge = createProcedureBridges(ipcRenderer, directorBridgeContracts);

const electronAPI: ElectronAPI = {
  ...bridge,
  appVersion: __APP_VERSION__,
  on: createEventBridge(ipcRenderer, eventsContract, 'parsed'),
};

contextBridge.exposeInMainWorld('electronAPI', electronAPI);
