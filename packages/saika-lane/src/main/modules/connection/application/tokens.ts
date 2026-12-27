// SPDX-License-Identifier: Apache-2.0
/** Target connection command tokens carry their input and output types for dispatch. */

import type { TargetManufacturer } from '@/main/modules/target/domain/TargetManufacturer';
import { defineCommand } from '@/main/shared-infra/cqrs/CommandBus';

/** Input for the target connection command */
export interface ConnectToTargetInput {
  portName: string;
  manufacturer: TargetManufacturer;
  baudRate?: number;
  deviceId?: string;
}

/** Return value of the target connection command */
export interface ConnectToTargetResult {
  connectionId: string;
}

/** Input for the target disconnection command */
export interface DisconnectFromTargetInput {
  connectionId: string;
}

export const ConnectToTargetToken = defineCommand<ConnectToTargetInput, ConnectToTargetResult>('ConnectToTarget', {
  changesRun: false,
});

/** Startup yields to an operator selection. A skipped automatic connection has no connection ID. */
export const ConnectSavedTargetToken = defineCommand<ConnectToTargetInput, ConnectToTargetResult | null>(
  'ConnectSavedTarget',
  { changesRun: false },
);

export const DisconnectFromTargetToken = defineCommand<DisconnectFromTargetInput>('DisconnectFromTarget', {
  changesRun: false,
});
