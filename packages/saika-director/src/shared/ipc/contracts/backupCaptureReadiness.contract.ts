import { z } from 'zod';

import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { OPERATIONAL_MODES } from './operationalSettings.schema';
import { uuidSchema } from './primitives.schema';

export const BackupCaptureReadinessSettingsSchema = z.object({
  competitionId: uuidSchema,
  eventId: uuidSchema.nullable(),
  mode: z.enum(OPERATIONAL_MODES),
  maximumAgeMilliseconds: z.number().int().min(1000).max(3_600_000),
});
export type BackupCaptureReadinessSettings = z.infer<typeof BackupCaptureReadinessSettingsSchema>;
const assessment = z.object({
  settings: BackupCaptureReadinessSettingsSchema,
  revision: z.string(),
  health: z.object({
    state: z.enum(['DISABLED', 'UNBOUND', 'HEALTHY', 'STOPPED', 'ERROR', 'WAITING', 'STALE']),
    issues: z.array(z.string()),
  }),
});
export type BackupCaptureReadinessDto = z.infer<typeof assessment>;
export const backupCaptureReadinessContract = defineContract('backupCaptureReadiness', {
  get: query(z.object({ competitionId: uuidSchema }), queryResponseSchema(assessment)),
  save: command(
    BackupCaptureReadinessSettingsSchema.extend({ expectedRevision: z.string() }),
    commandDataResponseSchema(assessment),
  ),
  sources: query(z.void(), queryResponseSchema(z.array(z.object({ eventId: uuidSchema, label: z.string() })))),
});
