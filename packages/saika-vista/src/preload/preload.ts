// SPDX-License-Identifier: Apache-2.0
import type { Contract, IpcErrorDto, ProcedureMap } from '@sasakiuri/saika-ipc';
import { createEventBridge, createProcedureBridge, type IpcInvoker } from '@sasakiuri/saika-ipc/preload';
import type { AppUpdateSource } from '@sasakiuri/saika-updater/renderer';
import { contextBridge, ipcRenderer } from 'electron';

import { OPERATOR_ARGUMENT, updaterContract, vistaContract, vistaEvents, type VistaBridge } from '../shared/ipc';

/** Invokes a procedure of `contracts` and resolves with its response once that matches the procedure's output schema. */
function validatingInvoker(contracts: Contract<string, ProcedureMap>[]): IpcInvoker {
  const outputs = new Map(
    contracts.flatMap((contract) =>
      Object.entries(contract.procedures).map(([key, procedure]) => [contract.channels[key]!, procedure.output]),
    ),
  );
  return {
    invoke: async (channel, ...args) => {
      const output = outputs.get(channel);
      if (!output) throw new Error(`Unknown IPC channel ${channel}`);
      return output.parse(await ipcRenderer.invoke(channel, ...args));
    },
  };
}

type Response = { success: boolean; data?: unknown; error?: IpcErrorDto };
type DataOf<R> = R extends { success: true; data: infer D } ? D : never;

/** The data of a successful update response; a failed one rejects with the main process's message. */
function unwrap<R extends Response>(response: R): DataOf<R> {
  if (!response.success) throw new Error(response.error?.message ?? 'Update request failed');
  return response.data as DataOf<R>;
}

const invoker = validatingInvoker([vistaContract, updaterContract]);
const events = createEventBridge(ipcRenderer, vistaEvents, 'parsed');
const bridge: VistaBridge = {
  ...createProcedureBridge(invoker, vistaContract),
  onChange: (callback) => events.changed(() => callback()),
};

// Keep both lists explicit so new procedures never reach a renderer by default.
// Main independently checks the current frame and its window for every invocation.
if (process.argv.includes(OPERATOR_ARGUMENT)) {
  const { getState, command, discover, onChange } = bridge;
  contextBridge.exposeInMainWorld('vista', { getState, command, discover, onChange });

  const updater = createProcedureBridge(invoker, updaterContract);
  const updates: AppUpdateSource = {
    getState: async () => unwrap(await updater.getUpdateState()),
    check: async () => unwrap(await updater.checkForUpdates()),
    install: async () => {
      unwrap(await updater.quitAndInstall());
    },
    onChange: events.updateStateChanged,
  };
  contextBridge.exposeInMainWorld('vistaUpdates', updates);
} else {
  const { getAudience, rendered, onChange } = bridge;
  contextBridge.exposeInMainWorld('vista', { getAudience, rendered, onChange });
}
