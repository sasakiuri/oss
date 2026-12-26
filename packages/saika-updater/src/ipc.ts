// SPDX-License-Identifier: Apache-2.0
import {
  command,
  commandDataResponseSchema,
  CommandResponseSchema,
  defineContract,
  query,
  queryResponseSchema,
} from '@sasakiuri/saika-ipc';

import { AppUpdateStateSchema } from './state';

/** Every app exposes the same operations. Vista supplies its existing wire channel names. */
export function createUpdaterContract(
  channels: { getUpdateState?: string; checkForUpdates?: string; quitAndInstall?: string } = {},
) {
  return defineContract('updater', {
    getUpdateState: query(queryResponseSchema(AppUpdateStateSchema), { channel: channels.getUpdateState }),
    checkForUpdates: command(commandDataResponseSchema(AppUpdateStateSchema), { channel: channels.checkForUpdates }),
    quitAndInstall: command(CommandResponseSchema, { channel: channels.quitAndInstall }),
  });
}
