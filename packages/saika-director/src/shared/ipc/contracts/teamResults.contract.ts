import { z } from 'zod';
import { defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { RankedResultDtoSchema } from './results.contract';
import { PARTICIPANT_GENDERS, PARTICIPANT_ENTRY_STATUSES } from './championship.contract';
import { uuidSchema } from './primitives.schema';

export const TEAM_RESULT_FORMATS = ['THREE_MEMBER', 'MIXED_PAIR'] as const;

const formatSchema = z.enum(TEAM_RESULT_FORMATS);
const genderSchema = z.enum(PARTICIPANT_GENDERS);
const entryStatusSchema = z.enum(PARTICIPANT_ENTRY_STATUSES);

const teamCompositionSchema = z.object({
  revision: z.number().int().positive(),
  source: z.enum(['FIRST_TEAM_RESULT', 'MIGRATED_ROSTER']),
  sourceResultId: z.string().nullable(),
  recordedAt: z.string(),
  rosterChanges: z.array(
    z.object({
      participantId: z.string(),
      playerName: z.string(),
      change: z.enum(['ADDED', 'REMOVED', 'DETAILS_CHANGED']),
    }),
  ),
});

const TeamResultSchema = z.object({
  rank: z.number().int().nonnegative(),
  teamId: z.string(),
  teamName: z.string(),
  nationCode: z.string().nullable(),
  composition: teamCompositionSchema.nullable(),
  eligible: z.boolean(),
  totalScore: z.number().nullable(),
  issues: z.array(z.string()),
  unresolvedTie: z.boolean(),
  ruleReferences: z.string(),
  tieEvidence: z.object({
    innerTens: z.number().int().nonnegative().nullable(),
    seriesTotals: z.array(z.number()),
    manualReviewRequired: z.boolean(),
  }),
  members: z.array(
    z.object({
      participantId: z.string(),
      teamEntrySource: z.enum(['CURRENT_ROSTER', 'FIRST_RESULT', 'MIGRATED_ROSTER', 'TEAM_COMPOSITION']),
      withheldResult: RankedResultDtoSchema.pick({ id: true, revision: true })
        .extend({ filedTeamId: z.string().nullable() })
        .optional(),
      sourceResult: RankedResultDtoSchema.pick({ id: true, revision: true }).nullable(),
      playerName: z.string(),
      familyName: z.string(),
      nationCode: z.string().nullable(),
      gender: genderSchema,
      entryStatus: entryStatusSchema,
      totalScore: z.number().nullable(),
      classificationCode: z.string().nullable(),
      decisionCount: z.number().int().nonnegative(),
    }),
  ),
});

export type TeamResultFormatDto = z.infer<typeof formatSchema>;
export type TeamResultDto = z.infer<typeof TeamResultSchema>;

const MixedTeamFinalResultSchema = z.object({
  id: uuidSchema,
  eventId: uuidSchema,
  sourceCompetitionId: uuidSchema,
  teamId: z.string(),
  teamName: z.string(),
  nationCode: z.string(),
  rank: z.number().int().min(1).max(4),
  stage1Total: z.number(),
  stage2Total: z.number(),
  totalScore: z.number(),
  eliminatedAtShot: z.number().int().positive().nullable(),
  shootoffId: uuidSchema.nullable(),
  remarks: z.string(),
  members: z
    .array(
      z.object({
        participantId: z.string(),
        playerName: z.string(),
        gender: genderSchema,
        firingPointNumber: z.number().int().positive(),
        stage1Shots: z.array(z.number()),
        stage2Shots: z.array(z.number()),
        totalScore: z.number(),
      }),
    )
    .length(2),
});
export type MixedTeamFinalResultDto = z.infer<typeof MixedTeamFinalResultSchema>;

export const teamResultsContract = defineContract('teamResults', {
  getQualification: query(
    z.object({ eventId: uuidSchema, format: formatSchema.default('THREE_MEMBER') }),
    queryResponseSchema(z.array(TeamResultSchema)),
  ),
  getMixedFinal: query(z.object({ eventId: uuidSchema }), queryResponseSchema(z.array(MixedTeamFinalResultSchema))),
});
