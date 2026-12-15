import { z } from 'zod';
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { OPERATIONAL_MODES } from './operationalSettings.schema';
import { uuidSchema } from './primitives.schema';

export const RELAY_ATHLETE_LIFECYCLE_SOURCES = ['MANUAL', 'LANE_REPORTED', 'IMPORT'] as const;

export const RELAY_ATHLETE_LIFECYCLE_STATES = ['CONFIRMED', 'REVOKED'] as const;

export const RELAY_ATHLETE_LIFECYCLE_REQUIREMENTS = [
  'ATHLETE_IDENTITY_BIB_VERIFIED',
  'EQUIPMENT_APPROVAL_VERIFIED',
  'FIREARM_UNLOADED_SAFETY_FLAG_VERIFIED',
  'PRINTOUT_ATHLETE_SIGNED',
  'PRINTOUT_OFFICIAL_INITIALLED',
  'ATHLETE_RELEASED',
] as const;

export const RELAY_ATHLETE_LIFECYCLE_PHASES = ['PRE_RELAY', 'POST_RELAY'] as const;

const phaseSchema = z.enum(RELAY_ATHLETE_LIFECYCLE_PHASES);
const requirementSchema = z.enum(RELAY_ATHLETE_LIFECYCLE_REQUIREMENTS);
const stateSchema = z.enum(RELAY_ATHLETE_LIFECYCLE_STATES);
const sourceSchema = z.enum(RELAY_ATHLETE_LIFECYCLE_SOURCES);

const athleteSchema = z.object({
  laneId: z.string().min(1),
  athleteId: z.string().min(1),
  athleteName: z.string().min(1),
  athleteStartNumber: z.number().int().positive(),
});

const scopeSchema = z.object({
  competitionId: z.string().min(1),
  relayNumber: z.number().int().positive(),
  phase: phaseSchema,
});

const entrySchema = scopeSchema.extend({
  id: uuidSchema,
  ...athleteSchema.shape,
  requirement: requirementSchema,
  state: stateSchema,
  source: sourceSchema,
  statement: z.string(),
  officialName: z.string(),
  recordedAt: z.string().datetime(),
});

const recordSchema = scopeSchema.extend({
  ...athleteSchema.shape,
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
  mayProceed: z.boolean(),
  items: z.array(
    z.object({
      requirement: requirementSchema,
      laneId: z.string(),
      athleteId: z.string(),
      phase: phaseSchema,
      label: z.string(),
      ruleReference: z.string(),
      required: z.boolean(),
      alternativeGroup: z.string().nullable(),
      confirmed: z.boolean(),
      latestEntry: entrySchema.nullable(),
    }),
  ),
});

export type RelayAthleteLifecycleScopePayload = z.infer<typeof scopeSchema>;
export type RelayAthleteIdentityPayload = z.infer<typeof athleteSchema>;
export type RecordRelayAthleteLifecyclePayload = z.infer<typeof recordSchema>;
export type RelayAthleteLifecycleEntryDto = z.infer<typeof entrySchema>;
export type RelayAthleteLifecycleAssessmentDto = z.infer<typeof assessmentSchema>;

export const relayAthleteLifecycleContract = defineContract('relayAthleteLifecycle', {
  record: command(recordSchema, commandDataResponseSchema(entrySchema)),
  assess: query(scopeSchema.extend({ athletes: z.array(athleteSchema) }), queryResponseSchema(assessmentSchema)),
});
