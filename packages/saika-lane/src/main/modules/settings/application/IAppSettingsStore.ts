// SPDX-License-Identifier: Apache-2.0
import type {
  AppSettingsInputDto,
  AppSettingsDto,
  ConnectionSettingsDto,
  MqttSettings,
  UserPreferencesDto,
} from '@/shared/ipc/contracts';

export interface IAppSettingsStore {
  getAll(): AppSettingsDto;
  replaceAll(settings: AppSettingsInputDto): AppSettingsDto;
  getConnectionSettings(): ConnectionSettingsDto | null;
  saveConnectionSettings(settings: ConnectionSettingsDto): AppSettingsDto;
  getUserPreferences(): UserPreferencesDto;
  saveUserPreferences(preferences: UserPreferencesDto): AppSettingsDto;
  getMqttSettings(): MqttSettings;
  saveMqttSettings(settings: MqttSettings): AppSettingsDto;
  getFilePath(): string;
}
