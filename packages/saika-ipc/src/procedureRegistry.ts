// SPDX-License-Identifier: Apache-2.0
import { ipcMain, type IpcMainInvokeEvent } from 'electron';

import type { Contract, InferHandlers, ProcedureDef, ProcedureMap } from './index';

interface ProcedureBinding {
  key: string;
  channel: string;
  proc: ProcedureDef;
  handler: (...args: unknown[]) => Promise<unknown>;
}

type Listener = (event: IpcMainInvokeEvent, payload: unknown) => Promise<unknown>;

interface RegistrationErrors {
  missingHandler(namespace: string, key: string): Error;
  duplicateChannel(channel: string): Error;
}

/** Owns the Electron channels installed by one router. Each contract registers as a unit. */
export class IpcProcedureRegistry<Payload extends 'received' | 'parsed' = 'parsed'> {
  private readonly channels = new Set<string>();

  constructor(private readonly errors: RegistrationErrors) {}

  register<C extends Contract<string, ProcedureMap>>(
    contract: C,
    handlers: InferHandlers<C, Payload>,
    createListener: (binding: ProcedureBinding) => Listener,
  ): void {
    const pending = new Map<string, Listener>();
    for (const [key, proc] of Object.entries(contract.procedures)) {
      const channel = contract.channels[key]!;
      const handler = handlers[key] as ProcedureBinding['handler'];
      if (!handler) throw this.errors.missingHandler(contract.namespace, key);
      if (this.channels.has(channel) || pending.has(channel)) throw this.errors.duplicateChannel(channel);
      pending.set(channel, createListener({ key, channel, proc, handler }));
    }

    const installed: string[] = [];
    try {
      for (const [channel, listener] of pending) {
        ipcMain.handle(channel, listener);
        installed.push(channel);
      }
    } catch (error) {
      for (const channel of installed) ipcMain.removeHandler(channel);
      throw error;
    }
    for (const channel of installed) this.channels.add(channel);
  }
}
