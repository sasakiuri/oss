// SPDX-License-Identifier: Apache-2.0
import { hasVoidInput } from '@sasakiuri/saika-ipc';
import type { InferHandlers, ProcedureDef } from '@sasakiuri/saika-ipc';
import { failedResponse, IpcProcedureRegistry, toIpcError } from '@sasakiuri/saika-ipc/main';
import { isCurrentMainFrame } from '@sasakiuri/saika-platform/window';
import type { UpdaterService } from '@sasakiuri/saika-updater/main';
import type { IpcMainInvokeEvent, WebContents } from 'electron';
import type { z } from 'zod';

import { audienceUpdate } from '../shared/audienceUpdates';
import { updaterContract, vistaContract } from '../shared/ipc';

import type { OutputWindows } from './OutputWindows';
import type { VistaApplication } from './VistaApplication';

// Vista returns the procedure value directly. Only updater handlers use response envelopes.
type Procedures = typeof vistaContract.procedures;
export type VistaHandlers = {
  [K in keyof Procedures]: (
    ...args: Parameters<InferHandlers<typeof vistaContract>[K]>
  ) => Promise<z.input<Procedures[K]['output']>>;
};

/** Registers the operator and audience handlers. */
export function registerIpcHandlers({
  application,
  operator,
  updating,
  updater,
  outputs,
}: {
  /** The running application; throws while Vista is starting. */
  application: () => VistaApplication;
  /** The operator window's web contents while that window exists. */
  operator: () => WebContents | undefined;
  /** Whether Vista is shutting down to install an update. */
  updating: () => boolean;
  updater: Pick<UpdaterService, 'getState' | 'checkForUpdates' | 'quitAndInstall'>;
  outputs: OutputWindows;
}): void {
  const requireOperator = (sender: unknown) => {
    const event = sender as IpcMainInvokeEvent;
    if (!isCurrentMainFrame(event) || event.sender !== operator())
      throw new Error('This operation requires the local operator window');
    if (updating()) throw new Error('Vista is restarting to install an update.');
    return application();
  };
  const audienceScreen = (sender: unknown) => {
    const event = sender as IpcMainInvokeEvent;
    const id = outputs.screenOf(event.sender);
    if (!isCurrentMainFrame(event) || id === undefined) throw new Error('This operation requires an audience window');
    return id;
  };
  const registry = new IpcProcedureRegistry({
    missingHandler: (namespace, key) => new Error(`Missing IPC handler ${namespace}.${key}`),
    duplicateChannel: (channel) => new Error(`Duplicate IPC channel ${channel}`),
  });
  // The handler's value or failure is the response itself; the preload validates it.
  registry.register(
    vistaContract,
    {
      getState: async (event) => requireOperator(event).view(),
      command: async (command, event) => requireOperator(event).command(command),
      discover: async (event) => requireOperator(event).discover(),
      getAudience: async (event) => application().state.audience(audienceScreen(event)),
      refreshAudience: async (versions, event) =>
        audienceUpdate(application().state.audience(audienceScreen(event)), versions),
      rendered: async (revision, event) => {
        const id = audienceScreen(event);
        if (application().state.document.screens.find((config) => config.id === id)?.revision !== revision) return;
        outputs.rendered(id, revision);
      },
    } satisfies VistaHandlers,
    (binding) => (event, payload) => invoke(binding, event, payload),
  );
  // The update procedures answer with the response envelope of their contract, as in Lane and Director.
  registry.register(
    updaterContract,
    {
      getUpdateState: async (event) => {
        requireOperator(event);
        return updater.getState();
      },
      checkForUpdates: async (event) => {
        requireOperator(event);
        return updater.checkForUpdates();
      },
      quitAndInstall: async (event) => {
        requireOperator(event);
        await updater.quitAndInstall();
      },
    },
    (binding) => async (event, payload) => {
      try {
        return { success: true, data: await invoke(binding, event, payload) };
      } catch (error) {
        return failedResponse(binding.proc.kind, toIpcError(error, { isDomainError: noDomainErrors }));
      }
    },
  );
}

/** Calls a handler with the input parsed by its procedure's schema; an invalid input rejects. */
async function invoke(
  { proc, handler }: { proc: ProcedureDef; handler: (...args: unknown[]) => Promise<unknown> },
  event: IpcMainInvokeEvent,
  payload: unknown,
): Promise<unknown> {
  return hasVoidInput(proc) ? handler(event) : handler(proc.input.parse(payload), event);
}

/** Vista has no domain error codes: every failure is sent as `UNKNOWN_ERROR` with its message. */
const noDomainErrors = (_error: Error): _error is Error & { code: string } => false;
