// SPDX-License-Identifier: Apache-2.0
/** Renderer bridge types inferred from the shared IPC contracts. */

import type { InferBridge, InferEventBridge } from '@sasakiuri/saika-ipc';

import type { eventsContract, shotInjectionContract } from '@/shared/ipc/contracts';
import type { LaneBridge } from '@/shared/ipc/laneBridgeContracts';

/**
 * Electron API interface exposed to Renderer Process
 */
export interface ElectronAPI extends LaneBridge {
  /** Whether the current window uses native OS chrome */
  readonly hasNativeWindowFrame: boolean;

  /** Application version from package.json */
  readonly appVersion: string;

  /** Shot recording without a target; present only in unpackaged builds (development and E2E). */
  readonly shotInjection?: InferBridge<typeof shotInjectionContract>;

  /** Event subscription methods */
  readonly on: InferEventBridge<typeof eventsContract>;
}

// ---------------------------------------------------------------------------
// Global Window interface extension
// ---------------------------------------------------------------------------

declare global {
  interface Window {
    /** Electron API exposed via preload script */
    electronAPI: ElectronAPI;
  }
}
