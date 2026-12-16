// SPDX-License-Identifier: MIT
import {
  command,
  commandDataResponseSchema,
  CommandResponseSchema,
  defineContract,
  query,
  queryResponseSchema,
} from '@sasakiuri/saika-ipc';
import { z } from 'zod';

import { DisciplineSchema, MqttBrokerUrlSchema, TargetManufacturerSchema } from '../schemas/common';

// ============================================================
// Settings data schemas
// ============================================================

/*
 * One schema per settings.json section. Each field carries the default a saved document falls back to,
 * and the other forms of the section are derived from it.
 */
const PersistedConnectionSettingsSchema = z.object({
  portName: z.string().default(''),
  manufacturer: TargetManufacturerSchema.default('KOHTO'),
  deviceId: z.string().default(''),
  serialNumber: z.string().default(''),
  vendorId: z.string().default(''),
  productId: z.string().default(''),
});

const PersistedUserPreferencesSchema = z.object({
  laneNumber: z.number().int().min(1).default(1),
  discipline: DisciplineSchema.nullable().default(null),
  competitionTypeId: z.string().default(''),
  audioVolume: z.number().int().min(0).max(100).default(50),
});

const LaneIdSchema = z.string().uuid();

/** The MQTT section as a document may hold it; main assigns the Lane ID when there is none. */
const PersistedMqttSettingsDraftSchema = z.object({
  enabled: z.boolean().default(false),
  brokerUrl: MqttBrokerUrlSchema.default(''),
  laneAlias: z.string().default(''),
  autoConnect: z.boolean().default(false),
  laneId: LaneIdSchema.optional(),
});

type WithoutDefaults<Shape extends z.core.$ZodShape> = {
  -readonly [K in keyof Shape]: Shape[K] extends z.ZodDefault<infer Field extends z.core.$ZodType> ? Field : Shape[K];
};

/** The section as a complete document from the renderer gives it: each defaulted field is required. */
function withoutDefaults<Shape extends z.core.$ZodShape>(
  section: z.ZodObject<Shape>,
): z.ZodObject<WithoutDefaults<Shape>> {
  const shape = Object.fromEntries(
    Object.entries(section.shape).map(([key, field]) => [
      key,
      field instanceof z.ZodDefault ? field.removeDefault() : field,
    ]),
  );
  return z.object(shape) as z.ZodObject<WithoutDefaults<Shape>>;
}

const AppSettingsInputConnectionSchema = withoutDefaults(PersistedConnectionSettingsSchema);
const AppSettingsInputUserPreferencesSchema = withoutDefaults(PersistedUserPreferencesSchema);
const AppSettingsInputMqttSchema = withoutDefaults(PersistedMqttSettingsDraftSchema);

/** The connection as the electron-store mirror keeps it: the device fields only when they are set. */
export const ConnectionSettingsSchema = AppSettingsInputConnectionSchema.partial({
  deviceId: true,
  serialNumber: true,
  vendorId: true,
  productId: true,
});

/**
 * A preferences update, in the form the electron-store mirror keeps: every field optional. Unlike the
 * section, it accepts any lane number and no null discipline.
 */
const UserPreferencesSchema = AppSettingsInputUserPreferencesSchema.partial().extend({
  laneNumber: z.number().optional(),
  discipline: DisciplineSchema.optional(),
});

export const PrintSettingsSchema = z.object({
  deviceName: z.string().default(''),
  pageSize: z.enum(['A4', 'A5', 'Letter', 'Legal']).default('A4'),
  landscape: z.boolean().default(false),
  copies: z.number().int().min(1).max(99).default(1),
  color: z.boolean().default(false),
  duplexMode: z.enum(['simplex', 'shortEdge', 'longEdge']).default('simplex'),
});

export const AppSettingsInputSchema = z.object({
  connection: AppSettingsInputConnectionSchema,
  userPreferences: AppSettingsInputUserPreferencesSchema,
  mqtt: AppSettingsInputMqttSchema,
  printing: PrintSettingsSchema.optional(),
});

export const MAX_SOFTWARE_INVENTORY_BYTES = 1024 * 1024;
const SoftwareInventoryRequestSchema = z.object({ profile: PersistedConnectionSettingsSchema });
const ReviewedSoftwareInventorySchema = z.object({
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  components: z.array(z.object({ name: z.string(), version: z.string() })),
});
export type ReviewedSoftwareInventory = z.infer<typeof ReviewedSoftwareInventorySchema>;

export const AppSettingsDraftSchema = z.object({
  printing: PrintSettingsSchema.default(() => PrintSettingsSchema.parse({})),
  connection: PersistedConnectionSettingsSchema.default(() => PersistedConnectionSettingsSchema.parse({})),
  userPreferences: PersistedUserPreferencesSchema.default(() => PersistedUserPreferencesSchema.parse({})),
  mqtt: PersistedMqttSettingsDraftSchema.default(() => PersistedMqttSettingsDraftSchema.parse({})),
});

export const AppSettingsSchema = z.object({
  printing: PrintSettingsSchema.default(() => PrintSettingsSchema.parse({})),
  connection: PersistedConnectionSettingsSchema,
  userPreferences: PersistedUserPreferencesSchema,
  mqtt: PersistedMqttSettingsDraftSchema.extend({ laneId: LaneIdSchema }),
});

const SettingsFileInfoSchema = z.object({
  path: z.string(),
});

// ============================================================
// Command input schemas
// ============================================================

const SaveConnectionSettingsInputSchema = z.object({
  settings: ConnectionSettingsSchema,
});

const SaveUserPreferencesInputSchema = z.object({
  preferences: UserPreferencesSchema,
});

const SaveAppSettingsInputSchema = z.object({
  settings: AppSettingsInputSchema,
});

// ============================================================
// Contract definition
// ============================================================

export const settingsContract = defineContract('settings', {
  savePrintSettings: command(z.object({ settings: PrintSettingsSchema }), CommandResponseSchema),
  saveConnectionSettings: command(SaveConnectionSettingsInputSchema, CommandResponseSchema, {
    channel: 'settings:save-connection-settings',
  }),
  getConnectionSettings: query(queryResponseSchema(ConnectionSettingsSchema), {
    channel: 'settings:get-connection-settings',
  }),
  saveUserPreferences: command(SaveUserPreferencesInputSchema, CommandResponseSchema, {
    channel: 'settings:save-user-preferences',
  }),
  getUserPreferences: query(queryResponseSchema(UserPreferencesSchema), {
    channel: 'settings:get-user-preferences',
  }),
  saveAppSettings: command(SaveAppSettingsInputSchema, CommandResponseSchema, {
    channel: 'settings:save-app-settings',
  }),
  getAppSettings: query(queryResponseSchema(AppSettingsSchema), {
    channel: 'settings:get-app-settings',
  }),
  reviewSoftwareInventory: command(
    SoftwareInventoryRequestSchema.extend({ original: z.string().max(MAX_SOFTWARE_INVENTORY_BYTES) }),
    commandDataResponseSchema(ReviewedSoftwareInventorySchema),
  ),
  getReviewedSoftwareInventory: query(
    SoftwareInventoryRequestSchema,
    queryResponseSchema(ReviewedSoftwareInventorySchema.nullable()),
  ),
  getSettingsFileInfo: query(queryResponseSchema(SettingsFileInfoSchema), {
    channel: 'settings:get-settings-file-info',
  }),
});

// ============================================================
// Exported inferred types
// ============================================================

export type ConnectionSettingsDto = z.infer<typeof ConnectionSettingsSchema>;
export type PrintSettingsDto = z.infer<typeof PrintSettingsSchema>;
export type UserPreferencesDto = z.infer<typeof UserPreferencesSchema>;
export type AppSettingsInputDto = z.infer<typeof AppSettingsInputSchema>;
export type AppSettingsDto = z.infer<typeof AppSettingsSchema>;
export type AppSettingsDraftDto = z.infer<typeof AppSettingsDraftSchema>;
export type SettingsFileInfoDto = z.infer<typeof SettingsFileInfoSchema>;
export type SaveConnectionSettingsInput = z.infer<typeof SaveConnectionSettingsInputSchema>;
export type SaveUserPreferencesInput = z.infer<typeof SaveUserPreferencesInputSchema>;
export type SaveAppSettingsInput = z.infer<typeof SaveAppSettingsInputSchema>;
