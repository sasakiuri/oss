import type { LaneCommandRecordStatus } from '@/shared/laneCommandOutcome';
import type { FinalCommandScriptCapability, RuleCommandScriptStep } from '@sasakiuri/saika-rules';

import type { ShootOffRoundClosedMetadata, ShootOffStartedMetadata } from './FinalOperationEntryMetadata';

export interface FinalOperationRun {
  readonly id: string;
  readonly competitionId: string;
  readonly eventId: string | null;
  readonly competitionTypeId: string;
  readonly rulePackId: string;
  readonly scriptVersion: string;
  readonly script: FinalCommandScriptCapability;
  readonly scheduledStartAt: string;
  readonly createdBy: string;
  readonly createdAt: string;
}

export type FinalOperationExecutionStatus = LaneCommandRecordStatus;
export type FinalOperationBranch = 'MAIN' | 'SHOOT_OFF';

/** The fields every Final run entry has. */
export interface FinalOperationEntryFields {
  readonly id: string;
  readonly runId: string;
  readonly branch: FinalOperationBranch;
  readonly iteration: number;
  readonly stepId: string | null;
  readonly stepSnapshot: RuleCommandScriptStep | null;
  readonly confirmationEntryId: string | null;
  readonly executionStatus: FinalOperationExecutionStatus | null;
  readonly commandId: string | null;
  readonly eligibleLaneIds: readonly string[];
  readonly statement: string;
  readonly officialName: string;
  readonly recordedAt: string;
}

/** A Final run entry; the shoot-off entries keep metadata of their own type. */
export type FinalOperationEntry = FinalOperationEntryFields &
  (
    | { readonly entryType: 'SHOOT_OFF_STARTED'; readonly metadata: ShootOffStartedMetadata | null }
    | { readonly entryType: 'SHOOT_OFF_ROUND_CLOSED'; readonly metadata: ShootOffRoundClosedMetadata | null }
    | {
        readonly entryType: 'STEP_CONFIRMED' | 'STEP_SKIPPED' | 'EXECUTION_RESULT' | 'ABORTED';
        readonly metadata: null;
      }
  );

export type FinalOperationEntryType = FinalOperationEntry['entryType'];

export interface FinalOperationShootOffShot {
  readonly id: string;
  readonly runId: string;
  readonly iteration: number;
  readonly laneId: string;
  readonly shotId: string;
  /** Competition-result score; may be HIT/MISS projected. */
  readonly scoreX10: number;
  /** Original effective source score retained for review. */
  readonly sourceScoreX10: number;
  readonly x: number | null;
  readonly y: number | null;
  readonly firedAt: string;
  readonly observedAt: string;
}

export interface IFinalOperationRepository {
  insertRun(run: FinalOperationRun): void;
  appendEntry(entry: FinalOperationEntry): void;
  findRunById(id: string): FinalOperationRun | null;
  findLatestRunByCompetition(competitionId: string): FinalOperationRun | null;
  findEntriesByRun(runId: string): FinalOperationEntry[];
  appendShootOffShot(shot: FinalOperationShootOffShot): void;
  findShootOffShotsByRun(runId: string): FinalOperationShootOffShot[];
}
