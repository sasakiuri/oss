// SPDX-License-Identifier: Apache-2.0
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { app } from 'electron';
import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import {
  createVistaHost,
  loadVistaCredentials,
  type VistaCredentials,
  VistaListener,
} from '@sasakiuri/saika-protocol/vista-node';
import { VISTA_PROTOCOL_VERSION, parseVistaSourcePath, type VistaIdentity } from '@sasakiuri/saika-protocol/Vista';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { vistaContract } from '@/shared/ipc/contracts';
import { Logger } from '@/shared/logging';
import { DirectorVistaSource } from './application/DirectorVistaSource';
import { SqliteVistaSourceStore } from './infra/SqliteVistaSourceStore';

const logger = Logger.create('vista');
export const vistaModule = defineModule({
  name: 'vista',
  deps: [
    'database',
    'eventBus',
    'ipcRouter',
    'appConfigService',
    'competitionTypeRegistry',
    'competitionShotJournal',
    'resultBoardSnapshotService',

    'finalOperationRepository',
    'finalControlRepository',
    'reserveTransferRepository',
    'eventResultRows',
    'championshipRecordReader',
  ],
  register(ctx) {
    let credentials: VistaCredentials;
    try {
      credentials = loadVistaCredentials(join(app.getPath('userData'), 'vista', 'credentials.json'));
    } catch (caught) {
      const error = `Vista credentials are unavailable: ${caught instanceof Error ? caught.message : String(caught)}`;
      logger.error(error);
      const unavailable = () => ({
        enabled: ctx.appConfigService.get('vista.enabled'),
        port: ctx.appConfigService.get('vista.port'),
        running: false,
        endpoints: [],
        sourceId: '',
        pairingSecret: '',
        error,
      });
      ctx.ipcRouter.register(vistaContract, {
        getSettings: async () => unavailable(),
        setSettings: async (input) => {
          if (input.enabled) throw new Error(error);
          ctx.appConfigService.setMany({ 'vista.enabled': false, 'vista.port': input.port });
          return unavailable();
        },
      });
      return;
    }
    const identity: VistaIdentity = {
      protocolVersion: VISTA_PROTOCOL_VERSION,
      sourceId: credentials.sourceId,
      bootId: randomUUID(),
      kind: 'director',
      name: 'Saika Director',
    };
    const source = new DirectorVistaSource(
      new SqliteVistaSourceStore(ctx.database),
      {
        finalOperations: ctx.finalOperationRepository,
        finalControls: ctx.finalControlRepository,
        reserveTransfers: ctx.reserveTransferRepository,
        results: ctx.eventResultRows,
        championships: ctx.championshipRecordReader,
      },
      ctx.competitionTypeRegistry,
      ctx.competitionShotJournal,
      ctx.resultBoardSnapshotService,
      identity,
      Date.now,
    );
    let projectionError: string | null = null;
    const unsubscribe = ctx.eventBus.on('MqttControlStateChanged', (event) => {
      try {
        source.observe(event.snapshot);
        projectionError = null;
      } catch (caught) {
        projectionError = `Vista source persistence failed: ${caught instanceof Error ? caught.message : String(caught)}`;
        logger.error(projectionError);
      }
    });
    let error: string | null = null;
    let stopped = false;
    const queue = new SerialQueue();
    const listener = new VistaListener((port) =>
      createVistaHost({
        identity,
        secret: credentials.secret,
        port,
        handle: (method, path) => {
          if (projectionError) throw new Error(projectionError);
          if (method !== 'GET') throw new Error('Vista source accepts read requests only');
          const request = parseVistaSourcePath(path);
          if (request?.kind === 'catalog') return source.catalog();
          if (request?.kind === 'snapshot') return source.snapshot(request.subjectId);
          throw new Error('Unknown Vista read endpoint');
        },
      }),
    );
    const settings = () => ({
      enabled: ctx.appConfigService.get('vista.enabled'),
      port: ctx.appConfigService.get('vista.port'),
      running: listener.running,
      endpoints: listener.endpoints,
      sourceId: identity.sourceId,
      pairingSecret: credentials.secret,
      error: error ?? projectionError,
    });
    ctx.ipcRouter.register(vistaContract, {
      getSettings: async () => settings(),
      setSettings: (input) =>
        queue.run(async () => {
          if (stopped) throw new Error('Vista module is stopped');
          try {
            await listener.replace(input.enabled ? input.port : null, {
              save: () => ctx.appConfigService.setMany({ 'vista.enabled': input.enabled, 'vista.port': input.port }),
              restoreOnFailure: true,
            });
            error = null;
          } catch (caught) {
            error = caught instanceof Error ? caught.message : String(caught);
            throw caught;
          }
          return settings();
        }),
    });
    return {
      lifecycle: [
        {
          name: 'vista',
          start: () =>
            queue.run(async () => {
              if (stopped || !ctx.appConfigService.get('vista.enabled')) return;
              try {
                await listener.replace(ctx.appConfigService.get('vista.port'));
                error = null;
              } catch (caught) {
                error = caught instanceof Error ? caught.message : String(caught);
                logger.error('Vista listener could not start', caught);
              }
            }),
          stop: () => {
            unsubscribe();
            return queue.run(async () => {
              stopped = true;
              await listener.dispose();
            });
          },
        },
      ],
    };
  },
});
