// SPDX-License-Identifier: MIT
import { CommandResponseSchema, command, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { z } from 'zod';

import { DisciplineSchema } from '../schemas/common';

// ============================================================
// Shared enums / literals
// ============================================================

export const SessionModeSchema = z.enum(['SIGHTING', 'MATCH']);

export const ShotCompetitionContextSchema = z.object({
  competitionId: z.string(),
  stageIndex: z.number(),
  seriesIndex: z.number(),
});

// ============================================================
// Command input schemas
// ============================================================

const RecordShotInputSchema = z.object({
  sessionId: z.string(),
  impactPoint: z
    .object({
      x: z.number(),
      y: z.number(),
    })
    .nullable(),
  timestamp: z.string(),
});

const SwitchModeInputSchema = z.object({
  sessionId: z.string(),
  mode: SessionModeSchema,
});

// ============================================================
// Query input schemas
// ============================================================

const GetSessionScoreInputSchema = z.object({
  sessionId: z.string(),
});

const GetShotHistoryInputSchema = z.object({
  sessionId: z.string(),
});

// ============================================================
// DTO schemas (query responses)
// ============================================================

const SessionScoreDtoSchema = z.object({
  sessionId: z.string(),
  totalScore: z.number().int(),
  seriesScores: z.array(z.number().int()),
  shotCount: z.number(),
  discipline: DisciplineSchema,
  mode: SessionModeSchema,
});

export const ShotDtoSchema = z.object({
  id: z.string(),
  shotNumber: z.number(),
  seriesNumber: z.number().optional(),
  x: z.number().nullable(),
  y: z.number().nullable(),
  score: z.number().int(),
  innerTen: z.boolean(),
  timestamp: z.string(),
  mode: SessionModeSchema,
  isRecorded: z.boolean(),
  receivedAt: z.string().optional(),
  reportedMode: SessionModeSchema.nullable().optional(),
  competitionContext: ShotCompetitionContextSchema.nullable().optional(),
});

const NullifiedExtraDtoSchema = z.object({
  id: z.string(),
  receivedAt: z.string(),
  deviceScoreX10: z.number().nullable(),
  reportedMode: SessionModeSchema.nullable(),
  previousPositionLabel: z.string(),
  competitionContext: ShotCompetitionContextSchema.nullable(),
  detail: z.string().nullable(),
});

const ShotHistoryDtoSchema = z.object({
  sessionId: z.string(),
  shots: z.array(ShotDtoSchema),
  nullifiedExtras: z.array(NullifiedExtraDtoSchema),
});

// ============================================================
// Contract definition
// ============================================================

export const sessionContract = defineContract('session', {
  switchMode: command(SwitchModeInputSchema, CommandResponseSchema, {
    channel: 'command:switchMode',
  }),
  getSessionScore: query(GetSessionScoreInputSchema, queryResponseSchema(SessionScoreDtoSchema), {
    channel: 'query:getSessionScore',
  }),
  getShotHistory: query(GetShotHistoryInputSchema, queryResponseSchema(ShotHistoryDtoSchema), {
    channel: 'query:getShotHistory',
  }),
});

/**
 * Records a shot without a target, for E2E tests. Main registers it and the preload exposes it only in unpackaged
 * builds (development and E2E); the shot bypasses target shot routing.
 */
export const shotInjectionContract = defineContract('shotInjection', {
  recordShot: command(RecordShotInputSchema, CommandResponseSchema, {
    channel: 'command:recordShot',
  }),
});

/**
 * The renderer argument main adds to the window of an unpackaged build. It only tells the preload to expose
 * shotInjectionContract; main alone decides whether the contract is served.
 */
export const SHOT_INJECTION_ARGUMENT = '--saika-lane-shot-injection';

// ============================================================
// Exported inferred types
// ============================================================

export type RecordShotInput = z.infer<typeof RecordShotInputSchema>;
export type SwitchModeInput = z.infer<typeof SwitchModeInputSchema>;
export type GetSessionScoreInput = z.infer<typeof GetSessionScoreInputSchema>;
export type GetShotHistoryInput = z.infer<typeof GetShotHistoryInputSchema>;
export type SessionScoreDto = z.infer<typeof SessionScoreDtoSchema>;
export type ShotDto = z.infer<typeof ShotDtoSchema>;
export type NullifiedExtraDto = z.infer<typeof NullifiedExtraDtoSchema>;
export type ShotHistoryDto = z.infer<typeof ShotHistoryDtoSchema>;
export type Discipline = z.infer<typeof DisciplineSchema>;
export type SessionMode = z.infer<typeof SessionModeSchema>;
