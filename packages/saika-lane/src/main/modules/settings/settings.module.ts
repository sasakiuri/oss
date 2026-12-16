// SPDX-License-Identifier: MIT
/** Registers settings handlers using the AppSettingsStore supplied by ServiceRegistry. */

import type { InferHandlers } from '@sasakiuri/saika-ipc';

import type { ModuleDefinition } from '@/main/composition/ModuleDefinition';
import { ErrorCatalog } from '@/shared/errors/ErrorCatalog';
import { settingsContract } from '@/shared/ipc/contracts';

import { SoftwareInventoryReviews } from './application/SoftwareInventoryReviews';
import { SqliteSoftwareInventoryOriginals } from './infra/SqliteSoftwareInventoryOriginals';

type SettingsDeps = 'database' | 'ipcRouter' | 'settingsStore' | 'storage';

export const settingsModule: ModuleDefinition<SettingsDeps> = {
  name: 'settings',
  deps: ['database', 'ipcRouter', 'settingsStore', 'storage'] as const,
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
};
