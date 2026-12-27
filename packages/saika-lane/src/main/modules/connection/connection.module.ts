// SPDX-License-Identifier: Apache-2.0
import { TargetConnectionSupport } from '@/main/modules/target/domain/TargetConnectionSupport';
import { getLogger } from '@/main/shared-infra/logging/createLogger';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { errorMessage } from '@/shared/errors/errorMessage';
import { connectionContract, eventsContract } from '@/shared/ipc/contracts';

import { connectionEventForwarding } from './application/connectionEventForwarding';
import { createConnectToTargetHandler } from './application/handlers/ConnectToTargetHandler';
import { createDisconnectFromTargetHandler } from './application/handlers/DisconnectFromTargetHandler';
import { TargetModeSynchronizer } from './application/TargetModeSynchronizer';
import { ConnectSavedTargetToken, ConnectToTargetToken, DisconnectFromTargetToken } from './application/tokens';
import { UnexpectedDisconnectRecorder } from './application/UnexpectedDisconnectRecorder';
import { createConnectionIpcHandlers } from './infra/ConnectionIpcHandlers';
import { createShotIngestionHandler } from './infra/ShotIngestionHandler';

export const connectionModule = defineModule({
  name: 'connection',
  deps: [
    'adapterRegistry',
    'commandBus',
    'shotObservationRepository',
    'startup',
    'sessionContextCache',
    'eventBus',
    'connectionRepository',
    'sessionRepository',
    'competitionRepository',
    'competitionInterruptionControl',
    'competitionShootOffControl',
    'timedTargetControl',
    'safetyStopControl',
    'usbManager',
    'ipcRouter',
    'mainWindow',
  ],
  register({
    adapterRegistry,
    commandBus,
    shotObservationRepository,
    startup,
    sessionContextCache,
    eventBus,
    connectionRepository,
    sessionRepository,
    competitionRepository,
    competitionInterruptionControl,
    competitionShootOffControl,
    timedTargetControl,
    safetyStopControl,
    usbManager,
    ipcRouter,
    mainWindow,
  }) {
    // Session context cache for synchronous access by USBDataPipeline
    usbManager.setSessionContextProvider(() => sessionContextCache.getContext());

    // Notify once a complete shot has been converted, before ingestion and persistence.
    usbManager.setOnShotDetected(() => {
      if (startup.isReady() && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(eventsContract.channels.shotReceived, {});
      }
    });

    // Subscribe before the asynchronous bootstrap so a live event cannot be
    // missed or overwritten by an older persisted snapshot.
    sessionContextCache.subscribeEvents();

    const modeSync = new TargetModeSynchronizer({
      sessionContext: sessionContextCache,
      sessionRepository,
      competitionRepository,
      competitionInterruptionControl,
      target: usbManager,
    });
    const requireRunReady = async (): Promise<void> => {
      if ((await startup.snapshot()).status !== 'READY')
        throw new Error('Restore the saved run before connecting the target');
    };
    const unexpectedDisconnects = new UnexpectedDisconnectRecorder(connectionRepository, eventBus, requireRunReady);

    const connectToTarget = createConnectToTargetHandler(connectionRepository, usbManager, eventBus, () =>
      modeSync.currentMode(),
    );

    const prepareConnection = async (): Promise<void> => {
      // The first connection after an app restart must not send the Session
      // row's stale SIGHTING mode before competition recovery has completed.
      await requireRunReady();
      await modeSync.settled();
    };

    // The saved-device scan may finish after the operator has connected and even disconnected again.
    let manualSelection = false;
    commandBus.register(ConnectSavedTargetToken, async (input) => {
      if (manualSelection) return null;
      await prepareConnection();
      return manualSelection ? null : connectToTarget(input);
    });
    commandBus.register(ConnectToTargetToken, async (input) => {
      manualSelection = true;
      await prepareConnection();
      await unexpectedDisconnects.flushBeforeConnect();
      return connectToTarget(input);
    });
    commandBus.register(
      DisconnectFromTargetToken,
      createDisconnectFromTargetHandler(connectionRepository, usbManager, eventBus, (id) =>
        unexpectedDisconnects.discard(id),
      ),
    );

    // Register IPC handlers via IpcRouter
    const connectionHandlers = createConnectionIpcHandlers({
      commandBus,
      usbManager,
      targetConnectionSupport: new TargetConnectionSupport(adapterRegistry),
    });
    ipcRouter.register(connectionContract, connectionHandlers);

    // Register shot ingestion handler: USB data → RecordShot command
    const handleShotIngestion = createShotIngestionHandler({
      eventBus,
      commandBus,
      sessionRepository,
      competitionRepository,
      shotObservationRepository,
      safetyStopReader: safetyStopControl,
      shootOffReader: competitionShootOffControl,
      interruptionReader: competitionInterruptionControl,
      timedTargetReader: timedTargetControl,
      onObservationFinalized: (evidenceId) => {
        eventBus.emit({
          type: 'ShotObservationRouted',
          timestamp: Date.now(),
          aggregateId: evidenceId,
          evidenceId,
        });
      },
    });
    usbManager.on('data', async (data) => {
      if (startup.isReady()) await handleShotIngestion(data);
    });

    usbManager.on('disconnected', (connection) => unexpectedDisconnects.record(connection));

    usbManager.on('connected', (reconnectedConnection) => {
      void (async () => {
        try {
          const isCurrent = () => usbManager.isCurrentConnection(reconnectedConnection.id, { requireConnected: true });
          const recovered = await unexpectedDisconnects
            .completeReconnect(reconnectedConnection, isCurrent)
            .catch(async (err: unknown) => {
              if (isCurrent()) {
                // The renderer cannot stop a retry whose ID was never announced. Claim the loss
                // before waiting for the port to close so a later connection keeps its own recovery.
                await Promise.all([usbManager.disconnect(), unexpectedDisconnects.flushAfterReconnectFailure()]);
              }
              throw err;
            });
          if (recovered) await modeSync.restoreAfterReconnect(isCurrent);
        } catch (err: unknown) {
          getLogger().warn('Failed to propagate automatic USB reconnect', 'main', {
            err: errorMessage(err),
          });
        }
      })();
    });

    usbManager.on('reconnectFailed', () => {
      void unexpectedDisconnects.flushAfterReconnectFailure();
    });

    modeSync.subscribe(eventBus);

    return { eventForwarding: connectionEventForwarding };
  },
});
