import { z } from 'zod';
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { uuidSchema } from './primitives.schema';

const laneSnapshot = z.object({
  laneId: uuidSchema,
  athleteName: z.string().min(1),
  /** Finals Start Number assigned from qualification ranking where the event requires it. */
  finalStartNumber: z.number().int().positive().optional(),
  totalShotCount: z.number().int().nonnegative(),
  totalScoreX10: z.number().int().nonnegative(),
  finished: z.boolean(),
  scoreBreakdown: z
    .array(
      z.object({
        stageIndex: z.number().int().nonnegative(),
        series: z.array(
          z.object({
            seriesIndex: z.number().int().nonnegative(),
            shotsX10: z.array(z.number().int().nonnegative()),
            seriesTotalX10: z.number().int().nonnegative(),
          }),
        ),
      }),
    )
    .optional(),
});

const assessmentInput = z.object({
  competitionId: uuidSchema,
  competitionTypeId: z.string().min(1),
  participantCount: z.number().int().min(2).max(99),
  lanes: z.array(laneSnapshot).min(2),
});

const assessment = z.object({
  status: z.enum(['NOT_DUE', 'READY', 'TIE', 'COMPLETE', 'INCONSISTENT']),
  afterShot: z.number().int().positive().nullable(),
  expectedRank: z.number().int().min(2).nullable(),
  activeLaneIds: z.array(uuidSchema),
  candidateLaneIds: z.array(uuidSchema),
  resolutionRequirement: z.enum(['CLEAR_LOWEST', 'COUNTBACK', 'FINAL_START_NUMBER', 'SHOOT_OFF_OR_JURY']).nullable(),
  ruleReference: z.string().min(1),
  guidance: z.string().min(1),
});

const commandAttempt = z.object({
  id: uuidSchema,
  commandId: uuidSchema,
  status: z.enum(['DONE', 'ERROR', 'TIMEOUT']),
  statement: z.string(),
  officialName: z.string(),
  recordedAt: z.string().datetime(),
});

const decision = z.object({
  id: uuidSchema,
  competitionId: uuidSchema,
  eventId: uuidSchema.nullable(),
  competitionTypeId: z.string(),
  participantCount: z.number().int().min(2),
  afterShot: z.number().int().positive(),
  rank: z.number().int().min(2),
  selectedLaneId: uuidSchema,
  scoreSnapshot: z.array(laneSnapshot),
  tiedLaneIds: z.array(uuidSchema),
  resolution: z.enum(['CLEAR_LOWEST', 'COUNTBACK', 'FINAL_START_NUMBER', 'SHOOT_OFF', 'JURY_DECISION']),
  resolutionStatement: z.string().nullable(),
  officialName: z.string(),
  ruleReference: z.string(),
  recordedAt: z.string().datetime(),
  voided: z.boolean(),
  commandCompleted: z.boolean(),
  commandAttempts: z.array(commandAttempt),
});

const recordDecision = assessmentInput.extend({
  id: uuidSchema.optional(),
  eventId: uuidSchema.optional(),
  selectedLaneId: uuidSchema,
  resolution: z.enum(['CLEAR_LOWEST', 'COUNTBACK', 'FINAL_START_NUMBER', 'SHOOT_OFF', 'JURY_DECISION']),
  resolutionStatement: z.string().trim().min(1).max(2000).optional(),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});

const recordCommandResult = z.object({
  id: uuidSchema.optional(),
  decisionId: uuidSchema,
  commandId: uuidSchema,
  status: z.enum(['DONE', 'ERROR', 'TIMEOUT']),
  statement: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});

const voidDecision = z.object({
  id: uuidSchema.optional(),
  decisionId: uuidSchema,
  reason: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});

export type FinalControlLaneSnapshotDto = z.infer<typeof laneSnapshot>;
export type FinalCheckpointAssessmentDto = z.infer<typeof assessment>;
export type FinalControlDecisionDto = z.infer<typeof decision>;
export type AssessFinalCheckpointPayload = z.infer<typeof assessmentInput>;
export type RecordFinalControlDecisionPayload = z.infer<typeof recordDecision>;
export type RecordFinalControlCommandResultPayload = z.infer<typeof recordCommandResult>;
export type VoidFinalControlDecisionPayload = z.infer<typeof voidDecision>;

export const finalControlContract = defineContract('finalControl', {
  list: query(z.object({ competitionId: uuidSchema }), queryResponseSchema(z.array(decision))),
  assess: query(assessmentInput, queryResponseSchema(assessment)),
  recordDecision: command(recordDecision, commandDataResponseSchema(decision)),
  recordCommandResult: command(recordCommandResult, commandDataResponseSchema(decision)),
  voidDecision: command(voidDecision, commandDataResponseSchema(decision)),
});
