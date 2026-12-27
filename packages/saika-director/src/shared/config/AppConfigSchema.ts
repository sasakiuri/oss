import { parseMqttEndpoint } from '@sasakiuri/saika-protocol/mqtt-endpoint';
import { z } from 'zod';
import { OPERATIONAL_MODES } from '../ipc/contracts/operationalSettings.schema';

export const MqttBrokerUrlSchema = z
  .string()
  .trim()
  .min(1)
  .refine((value) => !value.includes('@'), { message: 'Credentials must not be embedded in the MQTT broker URL' })
  .refine((value) => parseMqttEndpoint(value) !== null, { message: 'Invalid MQTT broker URL' });

const PersistedBooleanSchema = z.preprocess((value) => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
}, z.boolean());

/**
 * Application configuration schema.
 *
 * Provides type-safe access to the key-value TEXT app_settings table.
 * Each field converts the persisted string (or undefined) and supplies a default when unset.
 */
export const AppConfigSchema = z.object({
  'vista.enabled': PersistedBooleanSchema.default(false),
  'vista.port': z.coerce.number().int().min(1).max(65535).default(45832),
  'mqtt.broker.port': z.coerce.number().int().min(1).max(65535).default(1883),
  'mqtt.broker.url': MqttBrokerUrlSchema.default('mqtt://localhost:1883'),
  'mqtt.broker.mode': z.enum(['embedded', 'external']).default('embedded'),
  'mqtt.director.id': z.string().min(1).default('saika-director'),
  'mqtt.commandTimeoutMs': z.coerce.number().int().min(100).max(60_000).default(10_000),
  'mqtt.startDelayMs': z.coerce.number().int().min(0).max(30_000).default(3_000),
  'timingEvidence.mode': z.enum(OPERATIONAL_MODES).default('DISABLED'),
  'clockQuality.mode': z.enum(OPERATIONAL_MODES).default('ADVISORY'),
  'timedTargetReadiness.windowEnforcement': z.enum(OPERATIONAL_MODES).default('ADVISORY'),
  'timedTargetReadiness.boundedShotTiming': z.enum(OPERATIONAL_MODES).default('ADVISORY'),
  'timedTargetReadiness.physicalSignals': z.enum(OPERATIONAL_MODES).default('ADVISORY'),
  'clockQuality.maxAbsoluteOffsetMilliseconds': z.coerce.number().int().positive().default(250),
  'clockQuality.maxUncertaintyMilliseconds': z.coerce.number().int().positive().default(100),
  'clockQuality.maxSampleAgeMilliseconds': z.coerce.number().int().positive().default(300_000),
  'resultPublication.requireObservationReviews': PersistedBooleanSchema.default(true),
  'resultPublication.requireIncidentReports': PersistedBooleanSchema.default(true),
  'resultPublication.requireFinalRecoveriesComplete': PersistedBooleanSchema.default(true),
  'resultPublication.requireProtestCasesComplete': PersistedBooleanSchema.default(true),
  'resultPublication.requireEquipmentChecksComplete': PersistedBooleanSchema.default(true),
  'competitionAnnouncements.enabled': PersistedBooleanSchema.default(true),
});

export type AppConfig = z.infer<typeof AppConfigSchema>;
export type AppConfigKey = keyof AppConfig;
