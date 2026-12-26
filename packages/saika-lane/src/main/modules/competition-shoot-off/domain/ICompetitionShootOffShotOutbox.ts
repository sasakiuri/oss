// SPDX-License-Identifier: Apache-2.0
import type { CompetitionShootOffShotPayload } from '@sasakiuri/saika-protocol/CompetitionShootOffShot';

export interface ICompetitionShootOffShotOutbox {
  enqueue(payload: CompetitionShootOffShotPayload): void;
  /** Whether a shot was captured for a shoot-off; such a shot is published only on the shoot-off topic. */
  hasShot(shotId: string): boolean;
  /** Captured iterations for the requested shots, including shots already published. */
  iterationsByShot(competitionId: string, shotIds: readonly string[]): ReadonlyMap<string, number>;
  findByRound(runId: string, iteration: number, laneId: string): CompetitionShootOffShotPayload[];
  findPending(limit?: number): CompetitionShootOffShotPayload[];
  markPublished(shotId: string, publishedAt: Date): void;
}
