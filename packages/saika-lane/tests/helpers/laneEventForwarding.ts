// SPDX-License-Identifier: MIT
import { competitionEventForwarding } from '@/main/modules/competition/application/competitionEventForwarding';
import { connectionEventForwarding } from '@/main/modules/connection/application/connectionEventForwarding';
import { mqttEventForwarding } from '@/main/modules/mqtt/application/mqttEventForwarding';
import { sessionEventForwarding } from '@/main/modules/session/application/sessionEventForwarding';
import { timedTargetEventForwarding } from '@/main/modules/timed-target/application/timedTargetEventForwarding';

/** The renderer event forwarding of every Lane module, in the order the module catalog registers them. */
export const laneEventForwarding = [
  ...sessionEventForwarding,
  ...timedTargetEventForwarding,
  ...connectionEventForwarding,
  ...competitionEventForwarding,
  ...mqttEventForwarding,
];
