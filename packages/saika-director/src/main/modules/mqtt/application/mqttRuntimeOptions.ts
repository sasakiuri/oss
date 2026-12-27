// SPDX-License-Identifier: Apache-2.0
import {
  embeddedMqttSecurityFromEnvironment,
  type EmbeddedMqttSecurityConfig,
} from '../domain/EmbeddedMqttAccessPolicy';
import type { MqttCredentials } from '../domain/IMqttTransport';

type Environment = Readonly<Record<string, string | undefined>>;

/** The MQTT settings an installation passes through environment variables. */
export interface MqttRuntimeOptions {
  readonly embeddedBrokerSecurity: EmbeddedMqttSecurityConfig;
  readonly directorCredentials: MqttCredentials | undefined;
  /** `SAIKA_MQTT_DIRECTOR_ID`; when set, it replaces the persisted Director ID as the command issuer. */
  readonly directorId: string | undefined;
}

/** Reads the MQTT variables; an incomplete or invalid security setting is refused, never weakened. */
export function mqttRuntimeOptionsFromEnvironment(environment: Environment): MqttRuntimeOptions {
  return {
    embeddedBrokerSecurity: embeddedMqttSecurityFromEnvironment(environment),
    directorCredentials: mqttCredentialsFromEnvironment(environment),
    directorId: environment.SAIKA_MQTT_DIRECTOR_ID,
  };
}

/** Keeps the command issuer stable while allowing each installation to use a distinct trust identity. */
export function mqttDirectorId(configuredDirectorId: string | undefined, persistedDirectorId: string): string {
  const directorId = (configuredDirectorId ?? persistedDirectorId).trim();
  if (!directorId) {
    throw new Error(
      configuredDirectorId === undefined
        ? 'Persisted MQTT Director ID must not be empty'
        : 'SAIKA_MQTT_DIRECTOR_ID must not be empty',
    );
  }
  return directorId;
}

function mqttCredentialsFromEnvironment(environment: Environment): MqttCredentials | undefined {
  const username = environment.SAIKA_MQTT_DIRECTOR_USERNAME?.trim();
  const password = environment.SAIKA_MQTT_DIRECTOR_PASSWORD;
  if (username === undefined && password === undefined) return undefined;
  if (!username || !password?.trim()) {
    throw new Error('MQTT credentials require both SAIKA_MQTT_DIRECTOR_USERNAME and SAIKA_MQTT_DIRECTOR_PASSWORD');
  }
  return { username, password };
}
