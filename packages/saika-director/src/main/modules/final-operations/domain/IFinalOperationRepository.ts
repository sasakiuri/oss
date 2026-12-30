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

type FinalOperationExecutionStatus = LaneCommandRecordStatus;
export type FinalOperationBranch = 'MAIN' | 'SHOOT_OFF';

/** The fields every Final run entry has. */
interface FinalOperationEntryFields {
  readonly id: string;
  readonly runId: string;
  readonly branch: FinalOperationBranch;
  readonly iteration: number;
  readonly commandId: string | null;
  readonly eligibleLaneIds: readonly string[];
  readonly statement: string;
  readonly officialName: string;
  readonly recordedAt: string;
}

interface NoExecution {
  readonly confirmationEntryId: null;
  readonly executionStatus: null;
}

interface StepFields {
  readonly stepId: string;
  readonly stepSnapshot: RuleCommandScriptStep;
}

export type FinalOperationStepFields = FinalOperationEntryFields & StepFields & NoExecution;

/** The stored step and execution columns follow the checks on final_operation_entries. */
export type FinalOperationEntry =
  | (FinalOperationStepFields &
      (
        | { readonly entryType: 'SHOOT_OFF_STARTED'; readonly metadata: ShootOffStartedMetadata | null }
        | { readonly entryType: 'SHOOT_OFF_ROUND_CLOSED'; readonly metadata: ShootOffRoundClosedMetadata | null }
        | { readonly entryType: 'STEP_CONFIRMED' | 'STEP_SKIPPED'; readonly metadata: null }
      ))
  | (FinalOperationEntryFields &
      StepFields & {
        readonly entryType: 'EXECUTION_RESULT';
        readonly confirmationEntryId: string;
        readonly executionStatus: FinalOperationExecutionStatus;
        readonly metadata: null;
      })
  | (FinalOperationEntryFields &
      NoExecution & {
        readonly entryType: 'ABORTED';
        readonly stepId: null;
        readonly stepSnapshot: null;
        readonly metadata: null;
      });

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
  /** The last run appended for this competition, regardless of clock corrections. */
  findLatestRunByCompetition(competitionId: string): FinalOperationRun | null;
  /** Entries in ledger order, including repeated attempts recorded in the same millisecond. */
  findEntriesByRun(runId: string): FinalOperationEntry[];
  appendShootOffShot(shot: FinalOperationShootOffShot): void;
  findShootOffShotsByRun(runId: string): FinalOperationShootOffShot[];
}
