// SPDX-License-Identifier: MIT
import { randomUUID } from 'node:crypto';

import {
  AppSettingsSchema,
  type AppSettingsInputDto,
  type AppSettingsDto,
  type ConnectionSettingsDto,
  type MqttSettings,
  type UserPreferencesDto,
} from '@/shared/ipc/contracts';
import type { ILocalStorage } from '@/shared/storage/ILocalStorage';

import type { IAppSettingsStore } from '../application/IAppSettingsStore';
import {
  mergeLegacyUserPreferences,
  normalizeSettingsDraft,
  toLegacyConnectionSettings,
} from '../application/SettingsDocument';

import { AppSettingsFile } from './AppSettingsFile';
import { LegacySettingsBridge } from './LegacySettingsBridge';

interface AppSettingsStoreOptions {
  filePath: string;
  storage: ILocalStorage;
}

export class AppSettingsStore implements IAppSettingsStore {
  private readonly file: AppSettingsFile;
  private readonly legacy: LegacySettingsBridge;

  constructor(options: AppSettingsStoreOptions) {
    this.file = new AppSettingsFile(options.filePath);
    this.legacy = new LegacySettingsBridge(options.storage);
  }

  /** Creates settings.json on first run and refreshes the electron-store mirrors other services read. */
  initialize(): void {
    this.getAll();
  }

  getAll(): AppSettingsDto {
    const settings = this.loadSettings();
    this.legacy.syncLegacyStorage(settings);
    return settings;
  }

  replaceAll(settings: AppSettingsInputDto): AppSettingsDto {
    const normalized = this.normalizeDraft(settings, this.getPersistedLaneId() ?? this.legacy.getValidLegacyLaneId());
    this.file.write(normalized);
    this.legacy.syncLegacyStorage(normalized);
    return normalized;
  }

  getConnectionSettings(): ConnectionSettingsDto | null {
    const { connection } = this.getAll();
    if (!connection.portName) {
      return null;
    }

    return toLegacyConnectionSettings(connection);
  }

  saveConnectionSettings(settings: ConnectionSettingsDto): AppSettingsDto {
    const current = this.getAll();
    const preserveExistingIdentity =
      settings.portName === current.connection.portName && settings.manufacturer === current.connection.manufacturer;

    return this.replaceAll({
      ...current,
      connection: {
        portName: settings.portName,
        manufacturer: settings.manufacturer,
        deviceId: settings.deviceId ?? '',
        serialNumber: settings.serialNumber ?? (preserveExistingIdentity ? current.connection.serialNumber : ''),
        vendorId: settings.vendorId ?? (preserveExistingIdentity ? current.connection.vendorId : ''),
        productId: settings.productId ?? (preserveExistingIdentity ? current.connection.productId : ''),
      },
    });
  }

  getUserPreferences(): UserPreferencesDto {
    this.getAll();
    return this.legacy.getStoredLegacyUserPreferences();
  }

  saveUserPreferences(preferences: UserPreferencesDto): AppSettingsDto {
    const current = this.getAll();
    const nextLegacyPreferences = mergeLegacyUserPreferences(this.legacy.getStoredLegacyUserPreferences(), preferences);
    const nextSettings = this.replaceAll({
      ...current,
      userPreferences: {
        ...current.userPreferences,
        ...(preferences.laneNumber !== undefined ? { laneNumber: preferences.laneNumber } : {}),
        ...(preferences.audioVolume !== undefined ? { audioVolume: preferences.audioVolume } : {}),
        ...(preferences.discipline !== undefined ? { discipline: preferences.discipline } : {}),
        ...(preferences.competitionTypeId !== undefined ? { competitionTypeId: preferences.competitionTypeId } : {}),
      },
    });
    this.legacy.saveUserPreferences(nextLegacyPreferences);
    return nextSettings;
  }

  getMqttSettings(): MqttSettings {
    return this.getAll().mqtt;
  }

  saveMqttSettings(settings: MqttSettings): AppSettingsDto {
    const current = this.getAll();
    return this.replaceAll({
      ...current,
      mqtt: {
        ...settings,
        laneId: settings.laneId || current.mqtt.laneId,
      },
    });
  }

  getLaneId(): string {
    return this.getAll().mqtt.laneId;
  }

  getFilePath(): string {
    return this.file.path;
  }

  private loadSettings(): AppSettingsDto {
    return this.file.read(
      () => this.normalizeDraft(this.legacy.readInitialDraft()),
      (document) => this.normalizeDraft(this.legacy.mergeMissingSectionsFromLegacy(document)),
    );
  }

  private normalizeDraft(draft: unknown, preferredLaneId?: string | null): AppSettingsDto {
    const normalized = normalizeSettingsDraft(draft);
    const laneId = preferredLaneId ?? normalized.mqtt.laneId ?? this.legacy.getValidLegacyLaneId() ?? randomUUID();
    return AppSettingsSchema.parse({
      ...normalized,
      mqtt: { ...normalized.mqtt, laneId },
    });
  }

  private getPersistedLaneId(): string | null {
    return this.file.exists() ? this.loadSettings().mqtt.laneId : null;
  }
}
