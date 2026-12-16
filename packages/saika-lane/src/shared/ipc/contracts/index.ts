// SPDX-License-Identifier: MIT
/**
 * The contract objects and DTO types that code outside the contract files imports through one path. A name is
 * listed here only while something imports it through this file. The renderer imports only types from here and
 * runtime values from their contract file (dependency-cruiser no-renderer-runtime-to-contract-barrel).
 */
export { SHOT_INJECTION_ARGUMENT, sessionContract, shotInjectionContract } from './session.contract';
export type {
  Discipline,
  SessionMode,
  SessionScoreDto,
  ShotDto,
  NullifiedExtraDto,
  ShotHistoryDto,
} from './session.contract';

export { connectionContract } from './connection.contract';
export type { PortInfo, TargetDeviceDto, TargetManufacturer } from './connection.contract';

export {
  AppSettingsDraftSchema,
  AppSettingsSchema,
  ConnectionSettingsSchema,
  PrintSettingsSchema,
  settingsContract,
} from './settings.contract';
export type {
  AppSettingsDraftDto,
  AppSettingsInputDto,
  AppSettingsDto,
  ConnectionSettingsDto,
  PrintSettingsDto,
  SettingsFileInfoDto,
  UserPreferencesDto,
} from './settings.contract';

export { competitionContract } from './competition.contract';
export type { CompetitionStateDto, CompetitionTypeDto } from './competition.contract';

export { reportContract } from './report.contract';
export type { PrinterDto, ScoreSheetDto, ScoreSheetShotDto } from './report.contract';

export { eventsContract } from './events.contract';
export type {
  ConnectionStatus,
  ConnectionStatusChangedEventPayload,
  PhaseChangedEventPayload,
} from './events.contract';

export { windowContract } from './window.contract';

export { mqttContract } from './mqtt.contract';
export type {
  ConnectMqttInput,
  DeclareEstComplaintInput,
  EstComplaintContextDto,
  EstComplaintSignalDto,
  LaneSafetyStateDto,
  DirectorMembershipDto,
  MqttSettings,
  MqttStatus,
  QualificationMalfunctionSignalDto,
  RangeOfficerRequestDto,
  RequestRangeOfficerInput,
} from './mqtt.contract';

export { timedTargetContract } from './timedTarget.contract';
export type { TimedTargetStateDto } from './timedTarget.contract';

export { updaterContract } from './updater.contract';
export type { AppUpdateStateDto } from './updater.contract';

export { vistaContract } from './vista.contract';

export { startupContract } from './startup.contract';
export type { StartupStateDto } from './startup.contract';
