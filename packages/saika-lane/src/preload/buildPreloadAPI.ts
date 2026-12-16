// SPDX-License-Identifier: MIT
import { createEventBridge, createProcedureBridge, createProcedureBridges } from '@sasakiuri/saika-ipc/preload';
import { ipcRenderer } from 'electron';

import { SHOT_INJECTION_ENV, eventsContract, shotInjectionContract } from '@/shared/ipc/contracts';
import { laneBridgeContracts } from '@/shared/ipc/laneBridgeContracts';
import type { ElectronAPI } from '@/shared/types/ElectronAPI';

/**
 * Build the complete preload API from IPC contracts.
 *
 * Each namespace of `laneBridgeContracts` exposes its contract bridge unchanged. Shot injection is exposed only
 * when main marked an unpackaged build.
 */
export function buildPreloadAPI(): ElectronAPI {
  const bridge = createProcedureBridges(ipcRenderer, laneBridgeContracts);

  return {
    ...bridge,
    hasNativeWindowFrame: process.env.SAIKA_LANE_NATIVE_WINDOW_FRAME === '1',
    appVersion: __APP_VERSION__,
    ...(process.env[SHOT_INJECTION_ENV] === '1'
      ? { shotInjection: createProcedureBridge(ipcRenderer, shotInjectionContract) }
      : {}),
    on: createEventBridge(ipcRenderer, eventsContract, 'received'),
  };
}
