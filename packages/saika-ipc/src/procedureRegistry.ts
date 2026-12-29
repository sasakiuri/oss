// SPDX-License-Identifier: Apache-2.0
import { ipcMain } from 'electron';

import type { InferHandlers } from './bridgeTypes';
import type { Contract, ProcedureMap } from './contracts';
import {
  responseListener,
  type Listener,
  type ProcedureBinding,
  type ProcedureResponsePolicy,
} from './procedureResponses';

interface RegistrationErrors {
  missingHandler(namespace: string, key: string): Error;
  duplicateChannel(channel: string): Error;
}

/** Owns the Electron channels installed by one router. Each contract registers as a unit. */
export class IpcProcedureRegistry<Payload extends 'received' | 'parsed' = 'parsed'> {
  private readonly channels = new Set<string>();

  constructor(private readonly errors: RegistrationErrors) {}

  /** For applications whose procedures return command and query response envelopes. */
  registerResponses<C extends Contract<string, ProcedureMap>>(
    contract: C,
    handlers: InferHandlers<C, Payload>,
    policy: ProcedureResponsePolicy<Payload>,
  ): void {
    this.register(contract, handlers, (binding) => responseListener(binding, policy));
  }

  register<C extends Contract<string, ProcedureMap>>(
    contract: C,
    handlers: InferHandlers<C, Payload>,
    createListener: (binding: ProcedureBinding) => Listener,
  ): void {
    const pending = new Map<string, Listener>();
    for (const [key, proc] of Object.entries(contract.procedures)) {
      const channel = contract.channels[key]!;
      const handler = Object.hasOwn(handlers, key) ? (handlers[key] as ProcedureBinding['handler']) : undefined;
      if (typeof handler !== 'function') throw this.errors.missingHandler(contract.namespace, key);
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
