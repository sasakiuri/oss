// SPDX-License-Identifier: Apache-2.0
import { app } from 'electron';

import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { mqttContract } from '@/shared/ipc/contracts';

import { createMqttCommandHandlers } from './application/createMqttCommandHandlers';
import { createMqttPublishers } from './application/createMqttPublishers';
import { MqttConnectionController } from './application/MqttConnectionController';
import { mqttEventForwarding } from './application/mqttEventForwarding';
import { commandAuthorizationPolicyFromEnvironment } from './domain/CommandAuthorizationPolicy';
import { createMqttIpcHandlers } from './infra/createMqttIpcHandlers';
import { MqttClientService } from './infra/MqttClientService';

function mqttCredentialsFromEnvironment(
  environment: Readonly<Record<string, string | undefined>>,
): { username: string; password: string } | undefined {
  const username = environment.SAIKA_MQTT_LANE_USERNAME?.trim();
  const password = environment.SAIKA_MQTT_LANE_PASSWORD;
  if (username === undefined && password === undefined) return undefined;
  if (!username || !password?.trim()) {
    throw new Error('MQTT credentials require both SAIKA_MQTT_LANE_USERNAME and SAIKA_MQTT_LANE_PASSWORD');
  }
  return { username, password };
}

export const mqttModule = defineModule({
  name: 'mqtt',
  deps: [
    'membership',
    'laneAssignments',
    'startup',
    'eventBus',
    'ipcRouter',
    'laneIdentity',
    'settingsStore',
    'queryBus',
    'commandBus',
    'competitionRepository',
    'competitionTypes',
    'timerService',
    'competitionInterruptionControl',
    'competitionShootOffControl',
    'qualificationRecovery',
    'safetyStopControl',
    'laneSignals',
    'mqttWorkflows',
    'timedTargetControl',
    'competitionShootOffShotOutbox',
    'timingProfileService',
    'sessionRepository',
  ],
  register(deps) {
    const mqttClient = new MqttClientService();
    const isReady = () => deps.startup.isReady();
    const commandAuthorization = commandAuthorizationPolicyFromEnvironment(process.env);
    const mqttCredentials = mqttCredentialsFromEnvironment(process.env);

    const publishers = createMqttPublishers({
      ...deps,
      mqttClient,
      appVersion: app.getVersion(),
      isReady,
    });
    const { tier1Handler } = createMqttCommandHandlers({
      ...deps,
      mqttClient,
      commandAuthorization,
      publishers,
      isReady,
    });
    const connection = new MqttConnectionController({
      mqttClient,
      settingsStore: deps.settingsStore,
      laneIdentity: deps.laneIdentity,
      eventBus: deps.eventBus,
      isReady,
      credentials: mqttCredentials,
      hardwarePublisher: publishers.hardwarePublisher,
      retainedTopics: publishers.retainedTopics,
      tier1Handler,
      retainPublisher: publishers.retainPublisher,
    });
    deps.startup.afterReady(() => connection.afterReady());

    deps.ipcRouter.register(
      mqttContract,
      createMqttIpcHandlers({
        connection,
        membership: deps.membership,
        safetyStopControl: deps.safetyStopControl,
        settingsStore: deps.settingsStore,
        laneIdentity: deps.laneIdentity,
        laneSignals: deps.laneSignals,
        publishers,
      }),
    );

    return { eventForwarding: mqttEventForwarding };
  },
});
