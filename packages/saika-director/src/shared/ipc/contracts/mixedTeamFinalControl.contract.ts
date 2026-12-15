import { z } from 'zod';
import { command, commandDataResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { PARTICIPANT_GENDERS } from './championship.contract';
import { uuidSchema } from './primitives.schema';

const member = z.object({
  laneId: uuidSchema,
  participantId: z.string(),
  athleteName: z.string().min(1),
  gender: z.enum(PARTICIPANT_GENDERS),
  totalShotCount: z.number().int().nonnegative(),
  totalScoreX10: z.number().int().nonnegative(),
  finished: z.boolean(),
});
const team = z.object({
  teamId: z.string().min(1),
  teamName: z.string().min(1),
  nationCode: z.string().nullable(),
  members: z.array(member),
});
const input = z.object({
  competitionId: uuidSchema,
  competitionTypeId: z.string().min(1),
  teams: z.array(team).min(1),
});
const assessment = z.object({
  status: z.enum(['NOT_DUE', 'READY', 'TIE', 'COMPLETE', 'INCONSISTENT']),
  afterShot: z.number().int().positive().nullable(),
  expectedRank: z.number().int().min(2).max(4).nullable(),
  activeTeamIds: z.array(z.string()),
  candidateTeamIds: z.array(z.string()),
  guidance: z.string(),
});
const laneResult = z.object({
  laneId: uuidSchema,
  commandId: uuidSchema,
  status: z.enum(['DONE', 'ERROR', 'TIMEOUT']),
  error: z.string().nullable(),
});
const attempt = z.object({
  id: uuidSchema,
  laneResults: z.array(laneResult),
  statement: z.string(),
  officialName: z.string(),
  recordedAt: z.string().datetime(),
});
const decision = z.object({
  id: uuidSchema,
  competitionId: uuidSchema,
  eventId: uuidSchema.nullable(),
  competitionTypeId: z.string(),
  afterShot: z.number().int().positive(),
  rank: z.number().int().min(2).max(4),
  selectedTeamId: z.string(),
  memberLaneIds: z.array(uuidSchema).length(2),
  scoreSnapshot: z.array(team),
  tiedTeamIds: z.array(z.string()),
  resolution: z.enum(['CLEAR_LOWEST', 'SHOOT_OFF', 'JURY_DECISION']),
  resolutionStatement: z.string().nullable(),
  officialName: z.string(),
  ruleReference: z.string(),
  recordedAt: z.string().datetime(),
  voided: z.boolean(),
  commandCompleted: z.boolean(),
  latestLaneStatuses: z.record(uuidSchema, z.enum(['DONE', 'ERROR', 'TIMEOUT'])),
  commandAttempts: z.array(attempt),
});
const recordDecision = input.extend({
  id: uuidSchema.optional(),
  eventId: uuidSchema.optional(),
  selectedTeamId: z.string().min(1),
  resolution: z.enum(['CLEAR_LOWEST', 'SHOOT_OFF', 'JURY_DECISION']),
  resolutionStatement: z.string().trim().min(1).max(2000).optional(),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});
const recordBatch = z.object({
  id: uuidSchema.optional(),
  decisionId: uuidSchema,
  laneResults: z.array(laneResult).min(1),
  statement: z.string().trim().min(1).max(2000),
  officialName: z.string().trim().min(1).max(200),
  recordedAt: z.string().datetime().optional(),
});

export type MixedTeamFinalMemberDto = z.infer<typeof member>;
export type MixedTeamFinalSnapshotDto = z.infer<typeof team>;
export type MixedTeamFinalAssessmentDto = z.infer<typeof assessment>;
export type MixedTeamFinalDecisionDto = z.infer<typeof decision>;
export type AssessMixedTeamFinalPayload = z.infer<typeof input>;
export type RecordMixedTeamFinalDecisionPayload = z.infer<typeof recordDecision>;
export type RecordMixedTeamFinalCommandBatchPayload = z.infer<typeof recordBatch>;

export const mixedTeamFinalControlContract = defineContract('mixedTeamFinalControl', {
  list: query(z.object({ competitionId: uuidSchema }), queryResponseSchema(z.array(decision))),
  assess: query(input, queryResponseSchema(assessment)),
  recordDecision: command(recordDecision, commandDataResponseSchema(decision)),
  recordCommandBatch: command(recordBatch, commandDataResponseSchema(decision)),
});
