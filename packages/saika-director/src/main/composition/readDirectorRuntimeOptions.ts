// SPDX-License-Identifier: Apache-2.0
import { mqttRuntimeOptionsFromEnvironment } from '@/main/modules/mqtt';
import { relayAthleteLifecycleModeFrom } from '@/main/modules/relay-athlete-lifecycle';

import type { DirectorRuntimeOptions } from './ServiceRegistry';

const SPECTATOR_CLOCK_FLAG = '--spectator-clock=';

/** Reads the environment variables and command-line flags modules use; invalid MQTT security stops startup. */
export function readDirectorRuntimeOptions(
  environment: Readonly<Record<string, string | undefined>>,
  argv: readonly string[],
): DirectorRuntimeOptions {
  return {
    mqtt: mqttRuntimeOptionsFromEnvironment(environment),
    relayAthleteLifecycleMode: relayAthleteLifecycleModeFrom(environment.SAIKA_RELAY_ATHLETE_LIFECYCLE_MODE),
    spectatorClockProfile: argv
      .find((argument) => argument.startsWith(SPECTATOR_CLOCK_FLAG))
      ?.slice(SPECTATOR_CLOCK_FLAG.length),
  };
}
