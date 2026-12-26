// SPDX-License-Identifier: Apache-2.0
/**
 * The procedure contracts exposed unchanged to the renderer, keyed by their `window.electronAPI` namespace. The
 * renderer derives its services from this map, so it imports each contract from its file rather than the barrel.
 */
import type { InferBridges } from '@sasakiuri/saika-ipc';

import { competitionContract } from './contracts/competition.contract';
import { connectionContract } from './contracts/connection.contract';
import { mqttContract } from './contracts/mqtt.contract';
import { reportContract } from './contracts/report.contract';
import { sessionContract } from './contracts/session.contract';
import { settingsContract } from './contracts/settings.contract';
import { startupContract } from './contracts/startup.contract';
import { timedTargetContract } from './contracts/timedTarget.contract';
import { updaterContract } from './contracts/updater.contract';
import { vistaContract } from './contracts/vista.contract';
import { windowContract } from './contracts/window.contract';

export const laneBridgeContracts = {
  startup: startupContract,
  session: sessionContract,
  usb: connectionContract,
  competition: competitionContract,
  settings: settingsContract,
  report: reportContract,
  window: windowContract,
  mqtt: mqttContract,
  timedTarget: timedTargetContract,
  vista: vistaContract,
  updates: updaterContract,
} as const;

/** One method per contract procedure, named by its contract key. */
export type LaneBridge = Readonly<InferBridges<typeof laneBridgeContracts>>;
