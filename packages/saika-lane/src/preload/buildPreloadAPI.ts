// SPDX-License-Identifier: Apache-2.0
import { createEventBridge, createProcedureBridge, createProcedureBridges } from '@sasakiuri/saika-ipc/preload';
import { ipcRenderer } from 'electron';

import { SHOT_INJECTION_ARGUMENT, eventsContract, reportContract, shotInjectionContract } from '@/shared/ipc/contracts';
import { laneBridgeContracts } from '@/shared/ipc/laneBridgeContracts';
import type { ElectronAPI } from '@/shared/types/ElectronAPI';

export function buildPrintPreloadAPI() {
  const { getScoreSheet, printReady } = createProcedureBridge(ipcRenderer, reportContract);
  return { report: { getScoreSheet, printReady } };
}

/**
 * Build the complete preload API from IPC contracts.
 *
 * Each namespace of `laneBridgeContracts` exposes its contract bridge unchanged. Shot injection is exposed only when
 * main added its argument to this window (unpackaged builds); main serves it only then, so the preload cannot enable it.
 * A sandboxed preload sees `additionalArguments` in `process.argv`.
 */
export function buildPreloadAPI(): ElectronAPI {
  const bridge = createProcedureBridges(ipcRenderer, laneBridgeContracts);

  return {
    ...bridge,
    hasNativeWindowFrame: process.env.SAIKA_LANE_NATIVE_WINDOW_FRAME === '1',
    appVersion: __APP_VERSION__,
    ...(process.argv.includes(SHOT_INJECTION_ARGUMENT)
      ? { shotInjection: createProcedureBridge(ipcRenderer, shotInjectionContract) }
      : {}),
    on: createEventBridge(ipcRenderer, eventsContract, 'received'),
  };
}
