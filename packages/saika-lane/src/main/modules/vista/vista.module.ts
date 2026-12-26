// SPDX-License-Identifier: Apache-2.0
import { join } from 'node:path';

import { SerialQueue } from '@sasakiuri/saika-platform/serial-queue';
import { VISTA_PROTOCOL_VERSION, type VistaIdentity } from '@sasakiuri/saika-protocol/Vista';
import {
  createVistaHost,
  loadVistaCredentials,
  rotateVistaCredentials,
  type VistaCredentials,
  VistaListener,
} from '@sasakiuri/saika-protocol/vista-node';

import { laneClockEpoch } from '@/main/shared-infra/clockEpoch';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { errorMessage } from '@/shared/errors/errorMessage';
import { vistaContract } from '@/shared/ipc/contracts/vista.contract';

import { laneVistaShotContexts } from './application/LaneVistaProjection';
import { readVistaLaneAlias } from './application/readVistaLaneAlias';
import { LaneVistaSource } from './infra/LaneVistaSource';

export const vistaModule = defineModule({
  name: 'vista',
  deps: [
    'competitionShootOffShotOutbox',
    'userDataPath',
    'storage',
    'laneIdentity',
    'competitionRepository',
    'competitionCatalog',
    'sessionRepository',
    'timerService',
    'competitionInterruptionControl',
    'competitionShootOffControl',
    'ipcRouter',
    'eventBus',
  ],
  register({
    competitionShootOffShotOutbox,
    userDataPath,
    storage,
    laneIdentity,
    competitionRepository,
    competitionCatalog,
    sessionRepository,
    timerService,
    competitionInterruptionControl,
    competitionShootOffControl,
    ipcRouter,
    eventBus,
  }) {
    const credentialsPath = join(userDataPath, 'vista', 'credentials.json');
    let credentials: VistaCredentials;
    let identity: VistaIdentity;
    let source: LaneVistaSource;
    try {
      credentials = loadVistaCredentials(credentialsPath);
      identity = {
        protocolVersion: VISTA_PROTOCOL_VERSION,
        sourceId: credentials.sourceId,
        bootId: laneClockEpoch,
        kind: 'lane',
        name: readVistaLaneAlias(laneIdentity) ?? `Saika Lane ${laneIdentity.laneNumber() ?? 1}`,
      };
      source = new LaneVistaSource({
        identity,
        directory: join(userDataPath, 'vista', 'snapshots'),
        laneIdentity,
        competitions: competitionRepository,
        catalog: competitionCatalog,
        sessions: sessionRepository,
        timer: timerService,
        readShotContexts: laneVistaShotContexts,
        interruptions: competitionInterruptionControl,
        shootOffs: competitionShootOffControl,
        shootOffShots: competitionShootOffShotOutbox,
      });
    } catch (cause) {
      const error = errorMessage(cause, 'Vista source initialization failed');
      const unavailable = { enabled: false, sourceId: '', secret: '', endpoints: [], error };
      ipcRouter.register(vistaContract, {
        getStatus: async () => unavailable,
        resetPairing: async () => {
          throw new Error(error);
        },
        setEnabled: async ({ enabled }) => {
          if (enabled) throw new Error(error);
          storage.set('vista.enabled', false);
          return unavailable;
        },
      });
      return;
    }
    const listener = new VistaListener((port) =>
      createVistaHost({
        identity,
        secret: () => credentials.secret,
        port,
        handle: (method, path) => source.handle(method, path),
      }),
    );
    let error: string | null = null;
    const status = () => ({
      enabled: listener.running,
      sourceId: identity.sourceId,
      secret: credentials.secret,
      endpoints: listener.endpoints,
      error: error ?? source.getError(),
    });
    const rotatePairing = (previousPort: number | null) => {
      credentials = rotateVistaCredentials(credentialsPath);
      return previousPort;
    };
    const changes = new SerialQueue();
    const configure = (action: 'enable' | 'disable' | 'rotate') =>
      changes.run(async () => {
        error = null;
        try {
          const port = action === 'enable' ? 45831 : null;
          await listener.replace(action === 'rotate' ? rotatePairing : port, {
            save: (boundPort) => storage.set('vista.enabled', boundPort !== null),
          });
          return status();
        } catch (cause) {
          error = errorMessage(cause, 'Vista source failed');
          throw cause;
        }
      });
    ipcRouter.register(vistaContract, {
      getStatus: async () => status(),
      resetPairing: () => configure('rotate'),
      setEnabled: ({ enabled }) => configure(enabled ? 'enable' : 'disable'),
    });
    const refresh = (competitionId?: string) => {
      void source.refresh(competitionId).catch(() => {
        /* Persistence failure is shown by getStatus. */
      });
    };
    const refreshCompetition = (event: { aggregateId: string }) => refresh(event.aggregateId);
    const refreshSession = (event: { aggregateId: string }) => {
      void competitionRepository.findBySessionId(event.aggregateId).then(
        (competition) => refresh(competition?.id),
        () => refresh(),
      );
    };
    const unsubscribe = [
      eventBus.on('ShotRecorded', refreshSession),
      eventBus.on('SessionReset', refreshSession),
      eventBus.on('ModeSwitched', refreshSession),
      eventBus.on('AthleteTargetModeChanged', refreshCompetition),
      eventBus.on('CompetitionStarted', refreshCompetition),
      eventBus.on('CompetitionFinished', refreshCompetition),
      eventBus.on('PhaseChanged', refreshCompetition),
      eventBus.on('StageAdvanced', refreshCompetition),
      eventBus.on('TimerTick', refreshCompetition),
      eventBus.on('CompetitionInterruptionChanged', refreshCompetition),
    ];
    refresh();
    if (storage.get<boolean>('vista.enabled') === true)
      void configure('enable').catch(() => {
        /* Shown in settings. */
      });
    return {
      dispose: () => {
        for (const stop of unsubscribe) stop();
        source.dispose();
        void listener.dispose();
      },
    };
  },
});
