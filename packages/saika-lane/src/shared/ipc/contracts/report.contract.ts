// SPDX-License-Identifier: MIT
import { command, CommandResponseSchema, defineContract, query, queryResponseSchema } from '@sasakiuri/saika-ipc';
import { z } from 'zod';

import { DisciplineSchema } from '../schemas/common';

// ============================================================
// Command input schemas
// ============================================================

const OpenPrintWindowInputSchema = z.object({
  sessionId: z.string(),
});

// ============================================================
// Query input schemas
// ============================================================

const GetScoreSheetInputSchema = z.object({
  sessionId: z.string(),
});

// ============================================================
// DTO schemas (query responses)
// ============================================================

const ScoreSheetShotDtoSchema = z.object({
  /** Position in its series, from 1. */
  shotNumber: z.number(),
  value: z.number(),
  integerValue: z.number(),
  x: z.number().nullable(),
  y: z.number().nullable(),
  /** Target face and scoring gauge the shot was scored with; absent when none was recorded. */
  targetProfileId: z.string().min(1).optional(),
  scoringGaugeProfileId: z.string().min(1).optional(),
});

/** One printed series: its recorded series number, decimal and integer totals and its shots in order. */
const ScoreSheetSeriesDtoSchema = z.object({
  number: z.number().int(),
  total: z.number().int(),
  integerTotal: z.number().int(),
  shots: z.array(ScoreSheetShotDtoSchema),
});

const ScoreSheetDtoSchema = z.object({
  sessionId: z.string(),
  laneNumber: z.number(),
  relay: z.number(),
  playerName: z.string(),
  affiliation: z.string(),
  /** The series in print order. */
  series: z.array(ScoreSheetSeriesDtoSchema),
  totalScore: z.number().int(),
  totalIntegerScore: z.number(),
  disciplineName: z.string().optional(),
  discipline: DisciplineSchema,
});

const PrinterDtoSchema = z.object({
  name: z.string(),
  displayName: z.string(),
});

// ============================================================
// Contract definition
// ============================================================

export const reportContract = defineContract('report', {
  listPrinters: query(queryResponseSchema(z.array(PrinterDtoSchema))),
  printReady: command(z.object({ error: z.string().max(2000).optional() }), CommandResponseSchema),
  getScoreSheet: query(GetScoreSheetInputSchema, queryResponseSchema(ScoreSheetDtoSchema), {
    channel: 'query:getScoreSheet',
  }),
  openPrintWindow: command(OpenPrintWindowInputSchema, CommandResponseSchema, {
    channel: 'command:openPrintWindow',
  }),
});

// ============================================================
// Exported inferred types
// ============================================================

export type OpenPrintWindowInput = z.infer<typeof OpenPrintWindowInputSchema>;
export type GetScoreSheetInput = z.infer<typeof GetScoreSheetInputSchema>;
export type ScoreSheetShotDto = z.infer<typeof ScoreSheetShotDtoSchema>;
export type ScoreSheetSeriesDto = z.infer<typeof ScoreSheetSeriesDtoSchema>;
export type ScoreSheetDto = z.infer<typeof ScoreSheetDtoSchema>;
export type PrinterDto = z.infer<typeof PrinterDtoSchema>;
