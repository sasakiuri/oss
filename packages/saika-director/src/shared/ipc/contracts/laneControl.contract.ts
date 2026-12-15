/**
 * Lane control reads for the live boards. The namespace and the channel overrides keep the existing channel names, so
 * this is the one contract whose bridge key (`laneControl`) differs from its namespace.
 */
import { z } from 'zod';
import { LANE_PHASES } from '@/shared/constants/competition';
import { defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { uuidSchema } from './primitives.schema';

// ---------------------------------------------------------------------------
// Shared sub-schemas
// ---------------------------------------------------------------------------

const scoreSchema = z.number().min(0).max(10.9);
const channelSchema = z.number().int().min(1).max(99);
const lanePhaseSchema = z.enum(LANE_PHASES);

// ---------------------------------------------------------------------------
// DTO schemas (response types for queries)
// ---------------------------------------------------------------------------

const LaneControlDtoSchema = z.object({
  id: z.string(),
  channel: channelSchema,
  player: z
    .object({
      name: z.string(),
      affiliation: z.string(),
      participantId: z.string().optional(),
    })
    .nullable(),
  phase: lanePhaseSchema,
  unifiedPhase: lanePhaseSchema,
  stageIndex: z.number().int().min(0),
  seriesIndex: z.number().int().min(0),
  roundType: z.string(),
  stageName: z.string(),
  timer: z
    .object({
      remainingSeconds: z.number().min(0),
      totalSeconds: z.number().min(0),
    })
    .nullable(),
  preparationShots: z.array(scoreSchema),
  matchShots: z.array(scoreSchema),
  shootoffShots: z.array(scoreSchema),
  eliminated: z.boolean(),
  eliminationRank: z.number().int().positive().nullable(),
  totalScore: z.number().min(0),
  stage1Total: z.number().min(0),
  stage2Total: z.number().min(0),
  seriesScores: z.array(z.number().min(0)),
  recentShots: z.array(scoreSchema),
  shotNumber: z.number().int().min(0),
  lastScore: scoreSchema.nullable(),
  lastShotTime: z.number().min(0).nullable(),
  remainingTime: z.number().min(0),
  relayNumber: z.number().int().positive(),
});

const ScoreSheetShotDtoSchema = z.object({
  shotNumber: z.number(),
  value: z.number(),
  integerValue: z.number(),
  seriesNumber: z.number(),
  disposition: z.enum(['SCORED', 'MISS']),
});

const ScoreSheetDtoSchema = z.object({
  laneId: z.string(),
  channel: z.number(),
  relay: z.number(),
  playerName: z.string(),
  affiliation: z.string(),
  allShots: z.array(ScoreSheetShotDtoSchema),
  seriesScores: z.array(z.number()),
  totalScore: z.number(),
  totalIntegerScore: z.number(),
  eventName: z.string().optional(),
  championshipName: z.string().optional(),
  venue: z.string().optional(),
});

const GetScoreSheetsResponseSchema = z.object({
  success: z.boolean(),
  scoreSheets: z.array(ScoreSheetDtoSchema),
  error: z.string().optional(),
});

// ---------------------------------------------------------------------------
// Inferred types
// ---------------------------------------------------------------------------

// DTO types
export type LaneControlDto = z.infer<typeof LaneControlDtoSchema>;
export type ScoreSheetShotDto = z.infer<typeof ScoreSheetShotDtoSchema>;
export type ScoreSheetDto = z.infer<typeof ScoreSheetDtoSchema>;
export type GetScoreSheetsResponse = z.infer<typeof GetScoreSheetsResponseSchema>;

// ---------------------------------------------------------------------------
// Contract definition
// ---------------------------------------------------------------------------

export const laneControlContract = defineContract('unified-lane-control', {
  getAll: query(z.void(), queryResponseSchema(z.array(LaneControlDtoSchema)), {
    channel: 'unified-lane-control:get-all',
  }),

  getScoreSheets: query(
    z.object({ laneIds: z.array(uuidSchema).min(1) }),
    queryResponseSchema(GetScoreSheetsResponseSchema),
    { channel: 'laneControl:getScoreSheets' },
  ),
});
