// SPDX-License-Identifier: MIT
import type { Contract, ProcedureMap } from '@sasakiuri/saika-ipc';
import { createEventBridge, createProcedureBridge, type IpcInvoker } from '@sasakiuri/saika-ipc/preload';
import { AppUpdateStateSchema } from '@sasakiuri/saika-updater';
import { contextBridge, ipcRenderer } from 'electron';

import { vistaContract, vistaEvents, type VistaBridge } from '../shared/ipc';
import { VISTA_CHANNEL } from '../shared/ipcChannels';
import type { UpdateBridge } from '../shared/updateBridge';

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

const invoker = validatingInvoker([vistaContract]);
const events = createEventBridge(ipcRenderer, vistaEvents, 'parsed');
const bridge: VistaBridge = {
  ...createProcedureBridge(invoker, vistaContract),
  onChange: (callback) => events.changed(() => callback()),
};
contextBridge.exposeInMainWorld('vista', bridge);

const updates: UpdateBridge = {
  getState: async () => AppUpdateStateSchema.parse(await ipcRenderer.invoke(VISTA_CHANNEL.updatesState)),
  check: async () => AppUpdateStateSchema.parse(await ipcRenderer.invoke(VISTA_CHANNEL.updatesCheck)),
  install: () => ipcRenderer.invoke(VISTA_CHANNEL.updatesInstall),
  onChange: (callback) => {
    const listener = (_event: unknown, input: unknown) => callback(AppUpdateStateSchema.parse(input));
    ipcRenderer.on(VISTA_CHANNEL.updatesChanged, listener);
    return () => ipcRenderer.removeListener(VISTA_CHANNEL.updatesChanged, listener);
  },
};
contextBridge.exposeInMainWorld('vistaUpdates', updates);
