// SPDX-License-Identifier: Apache-2.0
import { app, BrowserWindow, Menu, powerMonitor } from 'electron';

import { focusStartupWindow } from '@/main/focusStartupWindow';
import { ContractEventForwarder } from '@/main/shared-infra/ipc';
import { initializeLogger } from '@/main/shared-infra/logging';
import { scheduleAutoConnect } from '@/main/startup/scheduleAutoConnect';
import { bindMainWindow } from '@/main/window/bindMainWindow';
import { startupContract } from '@/shared/ipc/contracts';

import { bindCompetitionEvents } from './bindCompetitionEvents';
import { createLaneServices, type LaneApplicationPaths } from './createLaneServices';
import { ModuleLoader } from './ModuleLoader';
import { laneModules } from './modules';

/** Composes the service graph, registers features, then binds the Electron window. */
export function createLaneApp(mainWindow: BrowserWindow, paths: LaneApplicationPaths): void {
  const logger = initializeLogger(mainWindow);
  Menu.setApplicationMenu(null);
  logger.info('Application initializing...', 'main');
  logger.debug(`VITE_DEV_SERVER_URL: ${process.env.VITE_DEV_SERVER_URL}`, 'main');
  const { registry } = createLaneServices(mainWindow, paths);
  const {
    database,
    eventBus,
    ipcRouter,
    startup,
    timedTargetControl,
    timerService,
    settingsStore,
    usbManager,
    commandBus,
  } = registry;
  const unbindCompetitionEvents = bindCompetitionEvents(eventBus, timedTargetControl);
  const modules = new ModuleLoader().load(laneModules, registry);
  let rendererLoaded!: () => void;
  const rendererReady = new Promise<void>((resolve) => {
    rendererLoaded = resolve;
  });
  startup.afterReady(async () => {
    await rendererReady;
    scheduleAutoConnect(settingsStore, usbManager, commandBus, Promise.resolve(await startup.snapshot()));
  });
  const initialize = () => startup.restore();
  const ready = initialize();
  const suspend = () => {
    startup.timingReady('suspend');
  };
  const resume = () => {
    startup.timingReady('resume');
  };
  powerMonitor.on('suspend', suspend);
  powerMonitor.on('resume', resume);
  const clockCheck = setInterval(() => startup.timingReady(), 1000);
  ipcRouter.register(startupContract, {
    getStartupState: async () => {
      await ready;
      return startup.snapshot();
    },
    retryStartup: async () => initialize(),
    setAsideSavedRun: async () => startup.setAsideSavedRun(),
  });

  const appUpdater = bindMainWindow(mainWindow, ipcRouter);
  // 4. Forward the modules' domain events to the renderer on their contract channels
  const eventForwarder = new ContractEventForwarder(eventBus, mainWindow, modules.eventForwarding);
  eventForwarder.start();
  mainWindow.once('closed', () => {
    // Modules release what they started before the application's own teardown below.
    modules.dispose();
    clearInterval(clockCheck);
    powerMonitor.off('suspend', suspend);
    powerMonitor.off('resume', resume);
    unbindCompetitionEvents();
    eventForwarder.stop();
    timedTargetControl.dispose();
    timerService.dispose();
  });
  app.once('will-quit', () => {
    if (database.open) database.close();
  });

  // Run renderer-load initialization from a single did-finish-load hook.
  mainWindow.webContents.once('did-finish-load', () => {
    focusStartupWindow(mainWindow);
    rendererLoaded();
    appUpdater.emitCurrentState();
    void appUpdater.checkForUpdates();
  });
}
