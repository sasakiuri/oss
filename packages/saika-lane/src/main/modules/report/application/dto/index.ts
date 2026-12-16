// SPDX-License-Identifier: MIT
import type { Discipline } from '@/shared/ipc/contracts';
import type { ScoringGaugeProfileId, TargetScoringProfileId } from '@/shared/target';

/**
 * Score sheet shot DTO
 */
export interface ScoreSheetShotDto {
  /** Sequential number within the series (1-10) */
  shotNumber: number;
  /** Decimal score */
  value: number;
  /** Integer score */
  integerValue: number;
  /** Series number */
  seriesNumber: number;
  /** Impact point X coordinate (mm, null = miss shot) */
  x: number | null;
  /** Impact point Y coordinate (mm, null = miss shot) */
  y: number | null;
  /** Target face the shot was scored with (absent = none recorded) */
  targetProfileId?: TargetScoringProfileId;
  /** Scoring gauge the shot was scored with (absent = none recorded) */
  scoringGaugeProfileId?: ScoringGaugeProfileId;
}

/**
 * Score sheet DTO
 */
export interface ScoreSheetDto {
  /** Session ID */
  sessionId: string;
  /** Lane number */
  laneNumber: number;
  /** Relay number (0 = not set) */
  relay: number;
  /** Player name (empty string = not set) */
  playerName: string;
  /** Affiliation (empty string = not set) */
  affiliation: string;
  /** Shots included in the print (match shots, or preparation shots when no match shots exist) */
  allShots: ScoreSheetShotDto[];
  /** Total score per series (decimal) */
  seriesScores: number[];
  /** Total score (decimal) */
  totalScore: number;
  /** Total score (integer) */
  totalIntegerScore: number;
  /** Discipline display name */
  disciplineName?: string;
  /** Discipline ID */
  discipline: Discipline;
}
