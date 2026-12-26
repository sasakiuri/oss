// SPDX-License-Identifier: Apache-2.0
import { z } from 'zod';

/*
 * A Lane answers a query sent on `laneQueryRequest` on the matching `laneQueryResponse` topic. The result of each
 * method is the object its schema below parses: keys the schema does not list are left out, and the keys are sent
 * in the order listed here.
 */

const ShotModeSchema = z.enum(['SIGHTING', 'MATCH']);

const DisciplineSchema = z.enum([
  'AIR_RIFLE_10M',
  'AIR_PISTOL_10M',
  'RIFLE_50M',
  'RIFLE_300M',
  'PISTOL_50M',
  'PISTOL_25M',
  'BEAM_RIFLE_10M',
  'BEAM_PISTOL_10M',
]);

/** The phase of the Lane's own competition record, which a query reports as it is stored. */
const LaneCompetitionPhaseSchema = z.enum([
  'IDLE',
  'ACTIVE',
  'SERIES_COMPLETE',
  'SERIES_ENTERED',
  'STAGE_ENTERED',
  'FINISHED',
]);

// ============================================================
// Requests
// ============================================================

export const LaneQueryShotListRequestSchema = z.object({
  requestId: z.string().uuid(),
  method: z.literal('get-shot-list'),
  params: z.object({
    sessionId: z.string().uuid(),
    stageIndex: z.number().int().min(0).optional(),
    seriesIndex: z.number().int().min(0).optional(),
    matchOnly: z.boolean().default(false),
  }),
});

export const LaneQueryScoreRequestSchema = z.object({
  requestId: z.string().uuid(),
  method: z.literal('get-score'),
  params: z.object({
    sessionId: z.string().uuid(),
  }),
});

export const LaneQueryCompetitionStateRequestSchema = z.object({
  requestId: z.string().uuid(),
  method: z.literal('get-competition-state'),
  params: z.object({}),
});

export const LaneQueryRequestSchema = z.discriminatedUnion('method', [
  LaneQueryShotListRequestSchema,
  LaneQueryScoreRequestSchema,
  LaneQueryCompetitionStateRequestSchema,
]);

// ============================================================
// Results
// ============================================================

/** `get-shot-list`: every recorded shot of the session and the extra shots Lane nullified in it. */
export const LaneShotListResultSchema = z.object({
  sessionId: z.string(),
  shots: z.array(
    z.object({
      id: z.string(),
      shotNumber: z.number(),
      seriesNumber: z.number(),
      x: z.number().nullable(),
      y: z.number().nullable(),
      score: z.number().int(),
      innerTen: z.boolean(),
      timestamp: z.string(),
      mode: ShotModeSchema,
      isRecorded: z.boolean(),
      receivedAt: z.string(),
      reportedMode: ShotModeSchema.nullable(),
      competitionContext: z
        .object({
          competitionId: z.string(),
          stageIndex: z.number(),
          seriesIndex: z.number(),
          athleteModeObserved: z.literal(true).optional(),
        })
        .nullable(),
    }),
  ),
  nullifiedExtras: z.array(
    z.object({
      id: z.string(),
      receivedAt: z.string(),
      deviceScoreX10: z.number().nullable(),
      reportedMode: ShotModeSchema.nullable(),
      detail: z.string().nullable(),
      previousPositionLabel: z.string(),
      competitionContext: z
        .object({
          competitionId: z.string(),
          phase: LaneCompetitionPhaseSchema,
          stageIndex: z.number(),
          seriesIndex: z.number(),
          stageScored: z.boolean(),
        })
        .nullable(),
    }),
  ),
});

/** `get-score`: the session's total and the totals of its series with shots, in tenths. */
export const LaneScoreResultSchema = z.object({
  sessionId: z.string(),
  totalScore: z.number().int(),
  seriesScores: z.array(z.number().int()),
  shotCount: z.number(),
  discipline: DisciplineSchema,
  mode: ShotModeSchema,
});

/** `get-competition-state`: the Lane's competition record for the competition of the request topic. */
export const LaneCompetitionStateResultSchema = z.object({
  acc: z.enum(['RING', 'DECIMAL']),
  interruption: z
    .object({
      interruptionId: z.string(),
      status: z.enum(['PAUSED', 'RESUME_PENDING', 'SIGHTING', 'RUNNING_MATCH']),
      remainingSeconds: z.number().nonnegative(),
      unlimitedSightingShots: z.boolean(),
      restartHold: z.boolean(),
      remainingTimeVerified: z.boolean(),
    })
    .nullable(),
  id: z.string(),
  sessionId: z.string(),
  phase: LaneCompetitionPhaseSchema,
  currentStageIndex: z.number(),
  currentSeriesIndex: z.number(),
  seriesShotCount: z.number(),
  timer: z.object({
    remainingSeconds: z.number(),
    totalSeconds: z.number(),
    formattedRemaining: z.string(),
    isExpired: z.boolean(),
  }),
  currentStageName: z.string(),
  scored: z.boolean(),
  shotsPerSeries: z.number(),
  targetProfileId: z.string().min(1).optional(),
  scoringGaugeProfileId: z.string().min(1).optional(),
  athleteTargetControl: z
    .object({
      officialSighting: z.boolean(),
      sightingAllowed: z.boolean(),
      matchAllowed: z.boolean(),
      matchUnavailableReason: z.literal('SIGHTING_REQUIRED').nullable(),
      selected: ShotModeSchema.nullable(),
      effective: ShotModeSchema,
    })
    .nullable(),
  effectiveMode: ShotModeSchema,
});

/** The result schema of each query method. */
export const LANE_QUERY_RESULT_SCHEMAS = {
  'get-shot-list': LaneShotListResultSchema,
  'get-score': LaneScoreResultSchema,
  'get-competition-state': LaneCompetitionStateResultSchema,
} as const;

export type LaneQueryMethod = keyof typeof LANE_QUERY_RESULT_SCHEMAS;

// ============================================================
// Responses
// ============================================================

function successResponse<M extends LaneQueryMethod>(method: M) {
  return z.object({
    requestId: z.string().uuid(),
    method: z.literal(method),
    ok: z.literal(true),
    result: LANE_QUERY_RESULT_SCHEMAS[method],
    respondedAt: z.string().datetime(),
  });
}

export const LaneQuerySuccessResponseSchema = z.discriminatedUnion('method', [
  successResponse('get-shot-list'),
  successResponse('get-score'),
  successResponse('get-competition-state'),
]);

/** `method` is `unknown` when the request could not be read. */
export const LaneQueryErrorResponseSchema = z.object({
  requestId: z.string().uuid(),
  method: z.string(),
  ok: z.literal(false),
  error: z.object({
    code: z.string(),
    message: z.string(),
  }),
  respondedAt: z.string().datetime(),
});

export const LaneQueryResponseSchema = z.union([LaneQuerySuccessResponseSchema, LaneQueryErrorResponseSchema]);

export type LaneQueryRequest = z.infer<typeof LaneQueryRequestSchema>;
export type LaneQuerySuccessResponse = z.input<typeof LaneQuerySuccessResponseSchema>;
export type LaneQueryErrorResponse = z.input<typeof LaneQueryErrorResponseSchema>;
