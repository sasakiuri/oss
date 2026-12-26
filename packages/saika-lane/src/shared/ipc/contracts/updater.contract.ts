// SPDX-License-Identifier: Apache-2.0
import { createUpdaterContract } from '@sasakiuri/saika-updater/ipc';

export { AppUpdateStateSchema } from '@sasakiuri/saika-updater';
export type { AppUpdateStateDto, AppUpdateStatus } from '@sasakiuri/saika-updater';

export const updaterContract = createUpdaterContract();
