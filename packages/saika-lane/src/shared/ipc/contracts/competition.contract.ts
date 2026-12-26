// SPDX-License-Identifier: Apache-2.0
import {
  CommandResponseSchema,
  command,
  commandDataResponseSchema,
  defineContract,
  query,
  queryResponseSchema,
} from '@sasakiuri/saika-ipc';
import { z } from 'zod';

import { PHASE_VALUES } from '@/shared/types/Phase';

import { InterruptionStatusSchema, ScoringAccSchema } from '../schemas/common';

import { SessionModeSchema } from './session.contract';

// ============================================================
// Command input schemas
// ============================================================

const StartCompetitionInputSchema = z.object({
  competitionTypeId: z.string(),
});

const SetAthleteTargetModeInputSchema = z.object({
  competitionId: z.string(),
  stageIndex: z.number().int().nonnegative(),
  seriesIndex: z.number().int().nonnegative(),
  mode: SessionModeSchema,
});

const CompetitionIdInputSchema = z.object({
  competitionId: z.string(),
});

// ============================================================
// DTO schemas (query responses)
// ============================================================

const TimerDtoSchema = z.object({
  remainingSeconds: z.number(),
  totalSeconds: z.number(),
  formattedRemaining: z.string(),
  isExpired: z.boolean(),
  running: z.boolean().optional(),
});

export const CompetitionStateDtoSchema = z.object({
  acc: ScoringAccSchema,
  interruption: z
    .object({
      interruptionId: z.string(),
      status: InterruptionStatusSchema,
      remainingSeconds: z.number().nonnegative(),
      unlimitedSightingShots: z.boolean(),
      restartHold: z.boolean(),
      remainingTimeVerified: z.boolean().optional(),
    })
    .nullable(),
  athleteTargetControl: z
    .object({
      officialSighting: z.boolean(),
      sightingAllowed: z.boolean(),
      matchAllowed: z.boolean(),
      matchUnavailableReason: z.literal('SIGHTING_REQUIRED').nullable(),
      selected: SessionModeSchema.nullable(),
      effective: SessionModeSchema,
    })
    .nullable(),
  /** The mode main records the next shot in, by the competition's one target-mode policy. */
  effectiveMode: SessionModeSchema,
  id: z.string(),
  sessionId: z.string(),
  phase: z.enum(PHASE_VALUES),
  currentStageIndex: z.number(),
  currentSeriesIndex: z.number(),
  seriesShotCount: z.number(),
  timer: TimerDtoSchema,
  currentStageName: z.string(),
  scored: z.boolean(),
  shotsPerSeries: z.number(),
  targetProfileId: z.string().min(1).optional(),
  scoringGaugeProfileId: z.string().min(1).optional(),
});

const CompetitionTypeDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
});

// ============================================================
// Custom response for startCompetition (returns competitionId)
// ============================================================

const StartCompetitionResponseSchema = commandDataResponseSchema(
  z.object({ competitionId: z.string(), sessionId: z.string() }),
);

// ============================================================
// Contract definition
// ============================================================

export const competitionContract = defineContract('competition', {
  startCompetition: command(StartCompetitionInputSchema, StartCompetitionResponseSchema),
  startStage: command(CompetitionIdInputSchema, commandDataResponseSchema(z.object({ sessionId: z.string() }))),
  startNextSeries: command(CompetitionIdInputSchema, CommandResponseSchema),
  advanceStage: command(CompetitionIdInputSchema, CommandResponseSchema),
  endStage: command(CompetitionIdInputSchema, CommandResponseSchema),
  finishCompetition: command(CompetitionIdInputSchema, CommandResponseSchema),
  setAthleteTargetMode: command(SetAthleteTargetModeInputSchema, commandDataResponseSchema(CompetitionStateDtoSchema)),
  getCompetitionState: query(CompetitionIdInputSchema, queryResponseSchema(CompetitionStateDtoSchema)),
  getCompetitionTypes: query(queryResponseSchema(z.array(CompetitionTypeDtoSchema))),
});

// ============================================================
// Exported inferred types
// ============================================================

export type StartCompetitionInput = z.infer<typeof StartCompetitionInputSchema>;
export type SetAthleteTargetModeInput = z.infer<typeof SetAthleteTargetModeInputSchema>;
export type CompetitionIdInput = z.infer<typeof CompetitionIdInputSchema>;
export type CompetitionStateDto = z.infer<typeof CompetitionStateDtoSchema>;
export type CompetitionTypeDto = z.infer<typeof CompetitionTypeDtoSchema>;
export type StartCompetitionResponse = z.infer<typeof StartCompetitionResponseSchema>;
