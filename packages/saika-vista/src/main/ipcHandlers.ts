// SPDX-License-Identifier: MIT
import { IpcProcedureRegistry } from '@sasakiuri/saika-ipc/main';
import type { UpdaterService } from '@sasakiuri/saika-updater/main';
import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { z } from 'zod';

import { vistaContract } from '../shared/ipc';
import { VISTA_CHANNEL } from '../shared/ipcChannels';

import type { OutputWindows } from './OutputWindows';
import type { VistaApplication } from './VistaApplication';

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
  const isMainFrame = (event: IpcMainInvokeEvent) => event.senderFrame === event.sender.mainFrame;
  const requireOperator = (sender: unknown) => {
    const event = sender as IpcMainInvokeEvent;
    if (!isMainFrame(event) || event.sender !== operator())
      throw new Error('This operation requires the local operator window');
    if (updating()) throw new Error('Vista is restarting to install an update.');
    return application();
  };
  const audienceScreen = (sender: unknown) => {
    const event = sender as IpcMainInvokeEvent;
    const id = outputs.screenOf(event.sender);
    if (!isMainFrame(event) || id === undefined) throw new Error('This operation requires an audience window');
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
      rendered: async (revision, event) => {
        const id = audienceScreen(event);
        if (application().state.document.screens.find((config) => config.id === id)?.revision !== revision) return;
        outputs.rendered(id, revision);
      },
    },
    ({ proc, handler }) =>
      async (event, payload) =>
        proc.input instanceof z.ZodVoid ? handler(event) : handler(proc.input.parse(payload), event),
  );
  ipcMain.handle(VISTA_CHANNEL.updatesState, (event) => {
    requireOperator(event);
    return updater.getState();
  });
  ipcMain.handle(VISTA_CHANNEL.updatesCheck, (event) => {
    requireOperator(event);
    return updater.checkForUpdates();
  });
  ipcMain.handle(VISTA_CHANNEL.updatesInstall, (event) => {
    requireOperator(event);
    return updater.quitAndInstall();
  });
}
