// SPDX-License-Identifier: Apache-2.0
import type { LaneInterruptionRecord, ResumeLaneCompetitionInput } from './LaneInterruptionRecord';

export type { ResumeLaneCompetitionInput } from './LaneInterruptionRecord';

export interface PauseLaneCompetitionInput {
  competitionId: string;
  interruptionId: string;
  pausedAt: Date;
}

export interface ResumeLaneMatchInput {
  competitionId: string;
  interruptionId: string;
}

export interface ICompetitionInterruptionControl {
  pause(input: PauseLaneCompetitionInput): Promise<LaneInterruptionRecord>;
  resume(input: ResumeLaneCompetitionInput, assertStillJoined?: () => void): Promise<LaneInterruptionRecord>;
  resumeMatch(input: ResumeLaneMatchInput, assertStillAllowed?: () => void): Promise<LaneInterruptionRecord>;
  get(competitionId: string): LaneInterruptionRecord | null;
  clear(competitionId: string): void;
}
