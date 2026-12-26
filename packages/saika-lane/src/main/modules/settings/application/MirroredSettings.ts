// SPDX-License-Identifier: Apache-2.0
import type { ILocalStorage } from '@/main/shared-infra/storage/ILocalStorage';
import { ConnectionSettingsSchema, type ConnectionSettingsDto } from '@/shared/ipc/contracts';

import type { LaneIdentity } from './LaneIdentity';

/*
 * electron-store keys into which AppSettingsStore mirrors parts of settings.json. Reading a mirror
 * neither reads nor rewrites settings.json.
 */
export const MIRRORED_LANE_ID_KEY = 'mqtt.laneId';
export const MIRRORED_MQTT_SETTINGS_KEY = 'mqtt.settings';
export const MIRRORED_USER_PREFERENCES_KEY = 'userPreferences';
export const MIRRORED_CONNECTION_SETTINGS_KEY = 'connectionSettings';

/**
 * The Lane identity in the mirrors. AppSettingsStore refreshes them at startup and whenever it reads or
 * saves settings.json, so they hold the saved identity.
 */
export function mirroredLaneIdentity(storage: Pick<ILocalStorage, 'get'>): LaneIdentity {
  return {
    laneId: () => storage.get<string>(MIRRORED_LANE_ID_KEY) ?? '',
    laneAlias: () => storage.get<{ laneAlias?: string }>(MIRRORED_MQTT_SETTINGS_KEY)?.laneAlias,
    laneNumber: () => storage.get<{ laneNumber?: number }>(MIRRORED_USER_PREFERENCES_KEY)?.laneNumber,
  };
}

/** The mirrored target connection settings, or null when none are stored; throws when they are malformed. */
export function readMirroredConnectionSettings(storage: Pick<ILocalStorage, 'get'>): ConnectionSettingsDto | null {
  return ConnectionSettingsSchema.nullable().parse(storage.get(MIRRORED_CONNECTION_SETTINGS_KEY) ?? null);
}
