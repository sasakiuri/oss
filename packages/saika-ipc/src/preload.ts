// SPDX-License-Identifier: Apache-2.0
/** Preload bridges. The app passes its `ipcRenderer`, so this module loads no Electron or Node code. */
import type { InferBridge, InferBridges, InferEventBridge } from './bridgeTypes';
import {
  hasVoidInput,
  parseIpcValue,
  type Contract,
  type EventContract,
  type EventMap,
  type ProcedureMap,
} from './contracts';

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
  return Object.fromEntries(
    Object.entries(contract.procedures).map(([key, proc]) => {
      const channel = contract.channels[key]!;
      const invoke = hasVoidInput(proc)
        ? () => ipcRenderer.invoke(channel)
        : (payload: unknown) => ipcRenderer.invoke(channel, payload);
      return [key, invoke];
    }),
  ) as InferBridge<C>;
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
  return Object.fromEntries(
    Object.entries(contract.events).map(([key, { schema }]) => {
      const channel = contract.channels[key]!;
      const subscribe = (callback: (data: unknown) => void) => {
        const listener: EventListener = (_event, data) => {
          const result = parseIpcValue(schema, data);
          if (result.success) {
            callback(payload === 'parsed' ? result.data : data);
          } else {
            console.error(`[IPC] Ignored invalid event payload for "${channel}"`, {
              issueCount: result.error.issues.length,
            });
          }
        };
        ipcRenderer.on(channel, listener);
        return () => {
          ipcRenderer.removeListener(channel, listener);
        };
      };
      return [key, subscribe];
    }),
  ) as InferEventBridge<C, Payload>;
}
