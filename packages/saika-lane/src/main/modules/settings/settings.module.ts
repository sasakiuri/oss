// SPDX-License-Identifier: MIT
/** Registers settings handlers using the AppSettingsStore supplied by ServiceRegistry. */

import type { InferHandlers } from '@sasakiuri/saika-ipc';

import { ErrorCatalog } from '@/main/shared-infra/errors/ErrorCatalog';
import { defineModule } from '@/main/shared-infra/module/ModuleDefinition';
import { settingsContract } from '@/shared/ipc/contracts';

import { SoftwareInventoryReviews } from './application/SoftwareInventoryReviews';
import { SqliteSoftwareInventoryOriginals } from './infra/SqliteSoftwareInventoryOriginals';

export const settingsModule = defineModule({
  name: 'settings',
  deps: ['database', 'ipcRouter', 'settingsStore', 'storage'],
  register({ database, ipcRouter, settingsStore, storage }) {
    const inventories = new SoftwareInventoryReviews(
      storage,
      new SqliteSoftwareInventoryOriginals(database),
      () => settingsStore.getAll().connection,
    );
    // Register IPC handlers via IpcRouter
    const settingsHandlers: InferHandlers<typeof settingsContract> = {
      savePrintSettings: async (input) => {
        settingsStore.replaceAll({ ...settingsStore.getAll(), printing: input.settings });
      },
      saveConnectionSettings: async (input) => {
        settingsStore.saveConnectionSettings(input.settings);
      },

      getConnectionSettings: async () => {
        const settings = settingsStore.getConnectionSettings();

        if (!settings) {
          throw ErrorCatalog.createError('SETTINGS_NOT_FOUND');
        }

        return settings;
      },

      saveUserPreferences: async (input) => {
        settingsStore.saveUserPreferences(input.preferences);
      },

      getUserPreferences: async () => settingsStore.getUserPreferences(),

      saveAppSettings: async (input) => {
        settingsStore.replaceAll(input.settings);
      },

      getAppSettings: async () => settingsStore.getAll(),

      reviewSoftwareInventory: async ({ profile, original }) => inventories.review(profile, original),
      getReviewedSoftwareInventory: async ({ profile }) => inventories.current(profile),

      getSettingsFileInfo: async () => ({
        path: settingsStore.getFilePath(),
      }),
    };

    ipcRouter.register(settingsContract, settingsHandlers);
  },
});
