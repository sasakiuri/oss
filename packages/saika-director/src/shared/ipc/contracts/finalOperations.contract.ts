import { LANE_COMMAND_RECORD_STATUSES } from '@/shared/laneCommandOutcome';
import { z } from 'zod';

import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { AcknowledgedRequirementIdsSchema } from './mqtt.contract';
import { uuidSchema } from './primitives.schema';

const commandTarget = z.object({
  stageId: z.string().min(1),
  stageIndex: z.number().int().nonnegative(),
  seriesIndex: z.number().int().nonnegative(),
  seriesCount: z.number().int().positive().optional(),
});

const commandTiming = z.discriminatedUnion('mode', [
  z.object({ mode: z.literal('SCHEDULED_START_OFFSET'), offsetSeconds: z.number().int() }),
  z.object({ mode: z.literal('AFTER_PREVIOUS'), delaySeconds: z.number().int().nonnegative() }),
  z.object({
    mode: z.literal('TIME_OR_ALL_SHOTS'),
    durationSeconds: z.number().int().positive(),
    shotsPerParticipant: z.number().int().positive(),
  }),
  z.object({ mode: z.literal('MANUAL') }),
]);

const firingPurpose = z.enum(['SIGHTING', 'MATCH', 'SHOOT_OFF']);
const timedTargetPurpose = z.enum(['SIGHTING', 'MATCH', 'SHOOT_OFF']);
const participantSelection = z.enum(['ALL_ACTIVE', 'TIED_ONLY', 'OFFICIAL_SELECTED']);
const commandEffect = z.discriminatedUnion('type', [
  z.object({ type: z.literal('NONE') }),
  z.object({
    type: z.literal('LOAD'),
    purpose: firingPurpose,
    participantSelection,
    target: commandTarget.optional(),
  }),
  z.object({
    type: z.literal('OPEN_FIRING'),
    purpose: firingPurpose,
    participantSelection,
    durationSeconds: z.number().int().positive(),
    shotsPerParticipant: z.number().int().positive().optional(),
    target: commandTarget.optional(),
  }),
  z.object({
    type: z.literal('RUN_TIMED_TARGET'),
    purpose: timedTargetPurpose,
    participantSelection,
    programId: z.string().min(1),
    shotsPerParticipant: z.number().int().positive(),
    target: commandTarget.optional(),
    requiredParticipantCount: z.number().int().positive().optional(),
    participantExecution: z.enum(['SIMULTANEOUS', 'SEQUENTIAL']).optional(),
    participantOrder: z.literal('FINAL_START_NUMBER_ASCENDING').optional(),
  }),
  z.object({ type: z.literal('CLOSE_FIRING'), purpose: firingPurpose, target: commandTarget.optional() }),
  z.object({ type: z.literal('CHECKPOINT'), afterMatchShot: z.number().int().positive().optional() }),
  z.object({ type: z.literal('DECLARE_RESULTS') }),
]);

export const FinalOperationScriptStepDtoSchema = z.object({
  id: z.string().min(1),
  actor: z.enum(['OFFICIAL', 'CRO', 'ANNOUNCER']),
  kind: z.enum(['CHECK', 'COMMAND', 'ANNOUNCEMENT', 'DECLARATION']),
  text: z.string().min(1),
  ruleReference: z.string().min(1),
  timing: commandTiming,
  effect: commandEffect,
});

const executionAttempt = z.object({
  id: uuidSchema,
  status: z.enum(LANE_COMMAND_RECORD_STATUSES),
  commandId: uuidSchema.nullable(),
  statement: z.string(),
  officialName: z.string(),
  recordedAt: z.string().datetime(),
});

const stepProjection = z.object({
  step: FinalOperationScriptStepDtoSchema,
  status: z.enum(['PENDING', 'AWAITING_CONFIRMATION', 'AWAITING_EXECUTION', 'COMPLETED', 'SKIPPED']),
  confirmationEntryId: uuidSchema.nullable(),
  eligibleLaneIds: z.array(uuidSchema),
  executionAttempts: z.array(executionAttempt),
  scheduledFor: z.string().datetime().nullable(),
});

const storedShootOffUnit = z.object({ unitId: z.string(), label: z.string(), laneIds: z.array(z.string()) });

/** The scoring snapshot of a started round; rounds started before it existed lack its fields. */
const shootOffStartedMetadata = z.object({
  checkpointStepId: z.string().optional(),
  shotsPerLane: z.number().int().positive().optional(),
  units: z.array(storedShootOffUnit).optional(),
});

/** The outcome of a closed round, as main reads it (older Lane-only outcomes name their Lanes as units). */
const shootOffRoundClosedMetadata = z.object({
  minimumScoreX10: z.number().optional(),
  eliminatedUnitId: z.string().nullable(),
  eliminatedUnitLabel: z.string().nullable(),
  eliminatedLaneIds: z.array(z.string()),
  eliminatedLaneId: z.string().nullable(),
  remainingTiedUnitIds: z.array(z.string()),
  remainingTiedLaneIds: z.array(z.string()),
  unitScores: z.array(storedShootOffUnit.extend({ scoreX10: z.number() })),
  shotsPerLane: z.number().int().positive().optional(),
  shots: z
    .array(
      z.object({
        laneId: z.string(),
        shotId: z.string(),
        scoreX10: z.number(),
        sourceScoreX10: z.number().optional(),
      }),
    )
    .optional(),
});

function entryOf<const EntryType extends string, Metadata extends z.ZodType>(
  entryTypes: readonly [EntryType, ...EntryType[]],
  metadata: Metadata,
) {
  return z.object({
    id: uuidSchema,
    entryType: z.enum(entryTypes),
    branch: z.enum(['MAIN', 'SHOOT_OFF']),
    iteration: z.number().int().nonnegative(),
    stepId: z.string().nullable(),
    confirmationEntryId: uuidSchema.nullable(),
    executionStatus: z.enum(LANE_COMMAND_RECORD_STATUSES).nullable(),
    commandId: uuidSchema.nullable(),
    eligibleLaneIds: z.array(uuidSchema),
    statement: z.string(),
    officialName: z.string(),
    recordedAt: z.string().datetime(),
    metadata,
  });
}

/** A run entry; only the shoot-off entries carry metadata, typed by their entry type. */
const entry = z.discriminatedUnion('entryType', [
  entryOf(['STEP_CONFIRMED', 'STEP_SKIPPED', 'EXECUTION_RESULT', 'ABORTED'], z.null()),
  entryOf(['SHOOT_OFF_STARTED'], shootOffStartedMetadata.nullable()),
  entryOf(['SHOOT_OFF_ROUND_CLOSED'], shootOffRoundClosedMetadata.nullable()),
]);

const shootOffShot = z.object({
  id: uuidSchema,
  iteration: z.number().int().positive(),
  laneId: uuidSchema,
  shotId: uuidSchema,
  scoreX10: z.number().int().min(0).max(109),
  sourceScoreX10: z.number().int().min(0).max(109),
  x: z.number().nullable(),
  y: z.number().nullable(),
  firedAt: z.string().datetime(),
  observedAt: z.string().datetime(),
});

const shootOffUnit = z.object({
  unitId: z.string().trim().min(1).max(200),
  label: z.string().trim().min(1).max(300),
  laneIds: z
    .array(uuidSchema)
    .min(1)
    .refine((ids) => new Set(ids).size === ids.length, 'Shoot-off unit Lane IDs must be unique'),
});

const shootOffProjection = z.object({
  iteration: z.number().int().positive(),
  checkpointStepId: z.string().min(1),
  eligibleLaneIds: z.array(uuidSchema).min(2),
  units: z.array(shootOffUnit).min(2),
  shotsPerLane: z.number().int().positive(),
  status: z.enum(['ACTIVE', 'AWAITING_RESOLUTION']),
  steps: z.array(stepProjection),
  currentStep: stepProjection.nullable(),
  shots: z.array(shootOffShot),
});

const run = z.object({
  id: uuidSchema,
  competitionId: uuidSchema,
  eventId: uuidSchema.nullable(),
  competitionTypeId: z.string().min(1),
  rulePackId: z.string().min(1),
  scriptVersion: z.string().min(1),
  scriptSource: z
    .object({
      organization: z.string().min(1),
      title: z.string().min(1),
      version: z.string().min(1),
    })
    .nullable(),
  scheduledStartAt: z.string().datetime(),
  createdBy: z.string().min(1),
  createdAt: z.string().datetime(),
  status: z.enum(['ACTIVE', 'COMPLETED', 'ABORTED']),
  currentBranch: z.enum(['MAIN', 'SHOOT_OFF']),
  currentStep: stepProjection.nullable(),
  steps: z.array(stepProjection),
  shootOff: shootOffProjection.nullable(),
  shootOffShots: z.array(shootOffShot),
  entries: z.array(entry),
});

/** The run takes the competition type of the MQTT competition. */
const createRun = z.object({
  competitionId: uuidSchema,
  eventId: uuidSchema.optional(),
  scheduledStartAt: z.string().datetime(),
  officialName: z.string().trim().min(1).max(200),
});

const confirmStep = z.object({
  runId: uuidSchema,
  stepId: z.string().min(1),
  eligibleLaneIds: z.array(uuidSchema).optional(),
  statement: z.string().trim().max(2000).optional(),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});

const executeStep = z.object({
  runId: uuidSchema,
  confirmationEntryId: uuidSchema,
  acknowledgedRequirementIds: AcknowledgedRequirementIdsSchema,
  declarationConfirmation: z
    .object({
      finalProtestsResolved: z.literal(true),
      resultProcessConfirmed: z.literal(true),
    })
    .optional(),
  officialName: z.string().trim().min(1).max(200),
});

const skipStep = z.object({
  runId: uuidSchema,
  stepId: z.string().min(1),
  reason: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});

const abortRun = z.object({
  runId: uuidSchema,
  reason: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});

const startShootOff = z
  .object({
    runId: uuidSchema,
    checkpointStepId: z.string().min(1),
    eligibleLaneIds: z
      .array(uuidSchema)
      .min(2)
      .refine((ids) => new Set(ids).size === ids.length),
    /** Optional for backward-compatible individual Finals; Mixed Team Finals require explicit two-Lane units. */
    units: z.array(shootOffUnit).min(2).max(100).optional(),
    reason: z.string().trim().min(1).max(2000),
    officialName: z.string().trim().min(1).max(200),
    recordedAt: z.string().datetime().optional(),
  })
  .superRefine((value, context) => {
    if (!value.units) return;
    if (new Set(value.units.map((unit) => unit.unitId)).size !== value.units.length) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['units'], message: 'Shoot-off unit IDs must be unique' });
    }
    const unitLaneIds = value.units.flatMap((unit) => unit.laneIds);
    if (new Set(unitLaneIds).size !== unitLaneIds.length) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['units'],
        message: 'A Lane may belong to only one shoot-off unit',
      });
    }
    if (
      unitLaneIds.length !== value.eligibleLaneIds.length ||
      unitLaneIds.some((laneId) => !value.eligibleLaneIds.includes(laneId))
    ) {
      context.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['units'],
        message: 'Shoot-off units must cover every eligible Lane exactly once',
      });
    }
  });

const closeShootOffRound = z.object({
  runId: uuidSchema,
  statement: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});

export type FinalOperationScriptStepDto = z.infer<typeof FinalOperationScriptStepDtoSchema>;
export type FinalOperationShootOffOutcomeDto = z.infer<typeof shootOffRoundClosedMetadata>;
export type FinalOperationRunDto = z.infer<typeof run>;
export type CreateFinalOperationRunPayload = z.infer<typeof createRun>;
export type ConfirmFinalOperationStepPayload = z.infer<typeof confirmStep>;
export type ExecuteFinalOperationStepPayload = z.infer<typeof executeStep>;
export type SkipFinalOperationStepPayload = z.infer<typeof skipStep>;
export type AbortFinalOperationRunPayload = z.infer<typeof abortRun>;
export type StartFinalOperationShootOffPayload = z.infer<typeof startShootOff>;
export type CloseFinalOperationShootOffRoundPayload = z.infer<typeof closeShootOffRound>;

export const finalOperationsContract = defineContract('finalOperations', {
  getByCompetition: query(z.object({ competitionId: uuidSchema }), queryResponseSchema(run.nullable())),
  create: command(createRun, commandDataResponseSchema(run)),
  confirmStep: command(confirmStep, commandDataResponseSchema(run)),
  executeStep: command(executeStep, commandDataResponseSchema(run)),
  skipStep: command(skipStep, commandDataResponseSchema(run)),
  abort: command(abortRun, commandDataResponseSchema(run)),
  startShootOff: command(startShootOff, commandDataResponseSchema(run)),
  closeShootOffRound: command(closeShootOffRound, commandDataResponseSchema(run)),
});
