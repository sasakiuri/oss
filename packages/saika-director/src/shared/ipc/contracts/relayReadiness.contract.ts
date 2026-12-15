import { z } from 'zod';

import { commandDataResponseSchema, defineContract, query, queryResponseSchema, command } from '@sasakiuri/saika-ipc';
import { OPERATIONAL_MODES } from './operationalSettings.schema';
import { uuidSchema } from './primitives.schema';

export const RELAY_READINESS_SOURCES = ['MANUAL', 'LANE_REPORTED', 'IMPORT'] as const;

export const RELAY_READINESS_STATES = ['CONFIRMED', 'REVOKED'] as const;

export const RELAY_READINESS_REQUIREMENTS = [
  'RANGE_EQUIPMENT_READY',
  'TARGET_MODE_CONFIRMED',
  'BACKUP_MEMORY_READY',
  'TARGET_WHITE_SURFACE_CLEAR',
  'TARGET_FRAME_MARKS_INDICATED',
  'CONTROL_SHEET_RENEWED',
  'BACKING_MATERIAL_CLEAR',
] as const;

export const RELAY_READINESS_PHASES = ['RELAY', 'SIGHTING', 'MATCH'] as const;

const startSettingsSchema = z.object({
  competitionId: z.string().min(1),
  relayNumber: z.number().int().positive(),
  mode: z.enum(OPERATIONAL_MODES),
});
export type RelayStartSettingsDto = z.infer<typeof startSettingsSchema>;

const phaseSchema = z.enum(RELAY_READINESS_PHASES);
const operationalPhaseSchema = z.enum(['SIGHTING', 'MATCH']);
const requirementSchema = z.enum(RELAY_READINESS_REQUIREMENTS);
const stateSchema = z.enum(RELAY_READINESS_STATES);
const sourceSchema = z.enum(RELAY_READINESS_SOURCES);

const scopeSchema = z.object({
  competitionId: z.string().min(1),
  relayNumber: z.number().int().positive(),
  phase: phaseSchema,
});

const assessmentScopeSchema = scopeSchema.extend({ phase: operationalPhaseSchema });

const entrySchema = z.object({
  id: uuidSchema,
  competitionId: z.string(),
  relayNumber: z.number().int().positive(),
  laneId: z.string().nullable(),
  phase: phaseSchema,
  requirement: requirementSchema,
  state: stateSchema,
  source: sourceSchema,
  statement: z.string(),
  officialName: z.string(),
  recordedAt: z.string().datetime(),
});

const recordSchema = scopeSchema.extend({
  laneId: z.string().min(1).nullable().optional(),
  requirement: requirementSchema,
  state: stateSchema,
  source: sourceSchema.default('MANUAL'),
  statement: z.string().min(1),
  officialName: z.string().min(1),
  recordedAt: z.string().datetime().optional(),
});

const assessmentSchema = z.object({
  mode: z.enum(OPERATIONAL_MODES),
  ready: z.boolean(),
  mayStart: z.boolean(),
  items: z.array(
    z.object({
      requirement: requirementSchema,
      laneId: z.string().nullable(),
      phase: phaseSchema,
      label: z.string().min(1),
      ruleReference: z.string(),
      required: z.boolean(),
      confirmed: z.boolean(),
      latestEntry: entrySchema.nullable(),
    }),
  ),
});

export type RelayReadinessScopePayload = z.infer<typeof scopeSchema>;
export type RecordRelayReadinessPayload = z.infer<typeof recordSchema>;
export type RelayReadinessEntryDto = z.infer<typeof entrySchema>;
export type RelayReadinessAssessmentDto = z.infer<typeof assessmentSchema>;

export const relayReadinessContract = defineContract('relayReadiness', {
  getStartSettings: query(z.object({ competitionId: z.string().min(1) }), queryResponseSchema(startSettingsSchema)),
  setStartSettings: command(startSettingsSchema, commandDataResponseSchema(startSettingsSchema)),
  record: command(recordSchema, commandDataResponseSchema(entrySchema)),
  assess: query(
    assessmentScopeSchema.extend({ laneIds: z.array(z.string().min(1)) }),
    queryResponseSchema(assessmentSchema),
  ),
});
