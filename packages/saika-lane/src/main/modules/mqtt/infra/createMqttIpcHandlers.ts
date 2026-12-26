// SPDX-License-Identifier: Apache-2.0
import type { LaneSignalServices } from '@/main/composition/ServiceRegistry';
import type { DirectorMembership } from '@/main/modules/lane-assignment';
import { currentLaneSafetyState, type ILaneSafetyStopControl } from '@/main/modules/safety-stop';
import type { IAppSettingsStore } from '@/main/modules/settings/application/IAppSettingsStore';
import type { LaneIdentity } from '@/main/modules/settings/application/LaneIdentity';
import type { LaneHandlers } from '@/main/shared-infra/ipc/IpcRouter';
import type { mqttContract } from '@/shared/ipc/contracts';

import type { MqttPublishers } from '../application/createMqttPublishers';
import { toEstComplaintSignalPayload } from '../application/EstComplaintSignalPublisher';
import type { MqttConnectionController } from '../application/MqttConnectionController';
import { toQualificationMalfunctionSignalPayload } from '../application/QualificationMalfunctionSignalPublisher';
import { toRangeOfficerRequestPayload } from '../application/RangeOfficerRequestPublisher';

import { laneSignalIpcHandlers } from './LaneSignalIpcHandlers';

export interface MqttIpcHandlerDeps {
  connection: Pick<MqttConnectionController, 'connect' | 'disconnect' | 'status'>;
  membership: Pick<DirectorMembership, 'snapshot'>;
  safetyStopControl: ILaneSafetyStopControl;
  settingsStore: Pick<IAppSettingsStore, 'getMqttSettings' | 'saveMqttSettings'>;
  laneIdentity: LaneIdentity;
  laneSignals: LaneSignalServices;
  publishers: Pick<
    MqttPublishers,
    | 'hardwarePublisher'
    | 'rangeOfficerRequestPublisher'
    | 'qualificationMalfunctionSignalPublisher'
    | 'estComplaintSignalPublisher'
  >;
}

/** Builds the renderer IPC handlers for MQTT connection, membership, safety, signals and settings. */
export function createMqttIpcHandlers(deps: MqttIpcHandlerDeps): LaneHandlers<typeof mqttContract> {
  const { connection, membership, safetyStopControl, settingsStore, laneIdentity, laneSignals, publishers } = deps;

  return {
    connectMqtt: (input) => connection.connect(input),
    disconnectMqtt: () => connection.disconnect(),
    getMqttStatus: async () => connection.status(),

    getDirectorMembership: async () => membership.snapshot,

    getSafetyState: async () => currentLaneSafetyState(safetyStopControl),

    ...laneSignalIpcHandlers(
      {
        procedures: {
          get: 'getRangeOfficerRequest',
          declare: 'requestRangeOfficer',
          clear: 'clearRangeOfficerRequest',
        },
        service: laneSignals.rangeOfficerRequests,
        declaration: (input) => input,
        publisher: publishers.rangeOfficerRequestPublisher,
        payload: toRangeOfficerRequestPayload,
        retainedLocally: {
          declared: '[MQTT Module] Range Officer request retained locally for retry',
          cleared: '[MQTT Module] Cleared Range Officer request retained locally for retry',
        },
      },
      laneIdentity,
    ),

    ...laneSignalIpcHandlers(
      {
        procedures: {
          get: 'getQualificationMalfunctionSignal',
          declare: 'declareQualificationMalfunction',
          clear: 'clearQualificationMalfunctionSignal',
        },
        service: laneSignals.qualificationMalfunction,
        declaration: async (input) => ({
          context: await laneSignals.qualificationMalfunctionContext.capture(),
          message: input.message,
        }),
        publisher: publishers.qualificationMalfunctionSignalPublisher,
        payload: toQualificationMalfunctionSignalPayload,
        retainedLocally: {
          declared: '[MQTT Module] Qualification malfunction signal retained locally for retry',
          cleared: '[MQTT Module] Cleared qualification malfunction signal retained locally for retry',
        },
      },
      laneIdentity,
    ),

    ...laneSignalIpcHandlers(
      {
        procedures: {
          get: 'getEstComplaintSignal',
          declare: 'declareEstComplaint',
          clear: 'clearEstComplaintSignal',
        },
        service: laneSignals.estComplaint,
        declaration: async (input) => ({
          issue: input.issue,
          context: await laneSignals.estComplaintContext.capture(),
          message: input.message,
        }),
        publisher: publishers.estComplaintSignalPublisher,
        payload: toEstComplaintSignalPayload,
        retainedLocally: {
          declared: '[MQTT Module] EST complaint signal retained locally for retry',
          cleared: '[MQTT Module] Cleared EST complaint signal retained locally for retry',
        },
      },
      laneIdentity,
    ),
    getEstComplaintContext: () => laneSignals.estComplaintContext.capture(),

    saveMqttSettings: async (input) => {
      settingsStore.saveMqttSettings(input);
      publishers.hardwarePublisher.setRuntimeLaneAlias(null);
      publishers.hardwarePublisher.publishState();
    },

    getMqttSettings: async () => settingsStore.getMqttSettings(),
  };
}
