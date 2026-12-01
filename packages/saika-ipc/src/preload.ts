// SPDX-License-Identifier: MIT
/** Preload bridges. The app passes its `ipcRenderer`, so this module loads no Electron or Node code. */
import { z } from 'zod';

import { validationIssues } from './index';
import type {
  Contract,
  EventContract,
  EventMap,
  InferBridge,
  InferBridges,
  InferEventBridge,
  ProcedureMap,
} from './index';

/** The part of Electron's `ipcRenderer` that the procedure bridge calls. */
export interface IpcInvoker {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>;
}

/**
 * Create a preload bridge namespace from a contract.
 * Maps each procedure to an `ipcRenderer.invoke(channel, payload)` call.
 *
 * - Procedures with z.void() input: () => ipcRenderer.invoke(channel)
 * - Procedures with input: (payload) => ipcRenderer.invoke(channel, payload)
 */
export function createProcedureBridge<C extends Contract<string, ProcedureMap>>(
  ipcRenderer: IpcInvoker,
  contract: C,
): InferBridge<C> {
  const bridge: Record<string, (...args: unknown[]) => Promise<unknown>> = {};

  for (const key of Object.keys(contract.procedures)) {
    const channel = (contract.channels as Record<string, string>)[key]!;
    const proc = contract.procedures[key]!;

    // Zod v4: use instanceof z.ZodVoid (NOT _def.typeName)
    if (proc.input instanceof z.ZodVoid) {
      bridge[key] = () => ipcRenderer.invoke(channel);
    } else {
      bridge[key] = (payload: unknown) => ipcRenderer.invoke(channel, payload);
    }
  }

  return bridge as InferBridge<C>;
}

/** Build each namespace with its contract's channels, including namespace aliases. */
export function createProcedureBridges<M extends Record<string, Contract<string, ProcedureMap>>>(
  ipcRenderer: IpcInvoker,
  contracts: M,
): InferBridges<M> {
  return Object.fromEntries(
    Object.entries(contracts).map(([namespace, contract]) => [namespace, createProcedureBridge(ipcRenderer, contract)]),
  ) as InferBridges<M>;
}

type EventListener = (event: unknown, data: unknown) => void;

interface IpcEventSource {
  on(channel: string, listener: EventListener): unknown;
  removeListener(channel: string, listener: EventListener): unknown;
}

/** Validate each notification. Lane forwards the received object and Director uses the parsed payload. */
export function createEventBridge<C extends EventContract<string, EventMap>, Payload extends 'received' | 'parsed'>(
  ipcRenderer: IpcEventSource,
  contract: C,
  payload: Payload,
): InferEventBridge<C, Payload> {
  const bridge: Record<string, (callback: (data: unknown) => void) => () => void> = {};
  for (const [key, { schema }] of Object.entries(contract.events)) {
    const channel = contract.channels[key]!;
    bridge[key] = (callback) => {
      const listener: EventListener = (_event, data) => {
        const result = schema.safeParse(data);
        if (result.success) {
          callback(payload === 'parsed' ? result.data : data);
        } else {
          console.error(`[IPC] Ignored invalid event payload for "${channel}"`, validationIssues(result.error));
        }
      };
      ipcRenderer.on(channel, listener);
      return () => ipcRenderer.removeListener(channel, listener);
    };
  }
  return bridge as InferEventBridge<C, Payload>;
}
