// SPDX-License-Identifier: MIT
import { createUpdaterContract } from '@sasakiuri/saika-updater/ipc';

export { AppUpdateStateSchema } from '@sasakiuri/saika-updater';
export type { AppUpdateStateDto, AppUpdateStatus } from '@sasakiuri/saika-updater';

export const updaterContract = createUpdaterContract({
  getUpdateState: 'updater:get-update-state',
  checkForUpdates: 'updater:check-for-updates',
  quitAndInstall: 'updater:quit-and-install',
});
